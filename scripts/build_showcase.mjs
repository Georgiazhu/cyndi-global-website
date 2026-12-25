#!/usr/bin/env node
/**
 * 集成构建：拉取 HRT/showcase，构建后合入主站 dist/showcase/
 *
 * 设计要点：
 * 1. showcase 是独立仓库（选品内容在那边维护），主站只负责承载产物。
 * 2. 拉取/构建失败不阻断主站构建 —— 沿用上一版产物，避免整站挂掉。
 * 3. showcase 的 base 必须是 /showcase/，产物内部是相对路径，拷贝到 dist/showcase/ 即可直接访问。
 */
import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, rmSync, readdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')
const OUT_DIR = join(REPO_ROOT, 'product-showcase', 'dist', 'showcase')
const TMP_DIR = join(REPO_ROOT, '.tmp-showcase-build')
const BRANCH = process.env.SHOWCASE_BRANCH || 'main'

// 候选仓库地址：仓库从 Georgiazhu 迁移到 HRT 期间，两边都尝试一遍。
// 只要有一个能克隆成功即可，构建不因属主变更而中断。
// Georgiazhu 在前：它始终公开可克隆，而 HRT 若为私有仓库会让克隆挂起。
const SHOWCASE_REPOS = process.env.SHOWCASE_REPO_URL
  ? [process.env.SHOWCASE_REPO_URL]
  : [
      'https://github.com/Georgiazhu/showcase.git',
      'https://github.com/HRT/showcase.git',
    ]

const log = (...a) => console.log('[showcase]', ...a)

// A clone that hangs would stall the whole Pages build (the check stays
// "Building" forever). Every git step therefore gets a hard timeout.
const GIT_TIMEOUT_MS = Number(process.env.SHOWCASE_GIT_TIMEOUT_MS || 120000)
// npm install / build legitimately take longer, but must not hang forever.
const NPM_TIMEOUT_MS = Number(process.env.SHOWCASE_NPM_TIMEOUT_MS || 600000)

function run(cmd, cwd, opts = {}) {
  return execSync(cmd, { cwd, stdio: 'pipe', encoding: 'utf8', ...opts })
}

function safeRun(cmd, cwd, timeout) {
  try {
    return { ok: true, out: run(cmd, cwd, timeout ? { timeout } : {}) }
  } catch (e) {
    const detail = (e.stdout || '') + (e.stderr || '')
    return { ok: false, out: detail, timedOut: e?.signal === 'SIGTERM' || e?.code === 'ETIMEDOUT' }
  }
}

function main() {
  // Add tenant-scoped navigation to both the static Dashboard and the React Catalog.
  // Keep the signed-in assistant in sync across all client portal documents.
  const assistantAssets = [
    '<link rel="stylesheet" href="/portal/dashboard/assistant.css?v=cyndi18">',
    '<link rel="preload" as="style" href="/portal/dashboard/assistant-panel.css?v=cyndi18">',
    ...['help-topics', 'order-answers', 'assistant'].map(file =>
      '<script defer src="/portal/dashboard/' + file + '.js?v=cyndi18"></script>'),
  ].join('\n')
  const guideAssets = assistantAssets + '\n' + '<script defer src="/portal/dashboard/insights-nav.js?v=7"></script><link rel="stylesheet" href="/portal/dashboard/guide.css?v=6"><script defer src="/portal/dashboard/guide.js?v=6"></script>'
  // Reassemble the public video outside the source tree. Serve a single seekable MP4.
  const parts = join(REPO_ROOT, 'media', 'portal-guide-v5')
  const video = Buffer.concat(Array.from({length:13}, (_, i) =>
    readFileSync(join(parts, 'part-' + String(i).padStart(2, '0') + '.bin'))))
  if (createHash('sha256').update(video).digest('hex') !== '58b2f008948397723ea5d911a9bd451d68fc84cd7312b4b6dd56a8fc2893e85b') {
    throw new Error('Portal video checksum mismatch')
  }
  writeFileSync(join(dirname(OUT_DIR), 'portal', 'dashboard', 'portal-guide-v5.mp4'), video)

  // Apply the theme to the built portal, leaving the source dashboard and all data untouched.
  const dashboard = join(dirname(OUT_DIR), 'portal', 'dashboard', 'index.html')
  if (existsSync(dashboard)) {
    const source = readFileSync(dashboard, 'utf8')
    if (!source.includes('/portal/dashboard/b1.css')) {
      const assets = [
        '<link rel="stylesheet" href="/portal/dashboard/font.css">',
        '<link rel="stylesheet" href="/portal/dashboard/b1.css?v=reqnav1">',
        '<script defer src="/portal/dashboard/b1.js?v=1"></script>',
        guideAssets,
      ].join('\n')
      writeFileSync(dashboard, source.replace('</head>', assets + '\n</head>')
        .replace(/(shipping-tab|personal-links-tab|public-link-tab|requisitions-switch)\.js\?v=20270116b/g, '$1.js?v=reqnav1')
        .replace('project-views.js?v=20270115a', 'project-views.js?v=b1a'))
    }
  }

  // The manual is a separate static document. Do not add Dashboard navigation here.
  const manual = join(dirname(dashboard), 'help', 'index.html')
  if (existsSync(manual)) {
    const html = readFileSync(manual, 'utf8')
    if (!html.includes('/portal/dashboard/assistant.js?')) {
      writeFileSync(manual, html.replace('</head>', assistantAssets + '\n</head>'))
    }
  }

  // 1. 拉取 showcase 仓库（依次尝试候选地址）
  let cloned = false
  for (const repo of SHOWCASE_REPOS) {
    if (existsSync(TMP_DIR)) rmSync(TMP_DIR, { recursive: true, force: true })
    mkdirSync(TMP_DIR, { recursive: true })

    const clone = safeRun(
      `git clone --depth 1 --single-branch --branch ${BRANCH} ${repo} .`,
      TMP_DIR,
      GIT_TIMEOUT_MS
    )
    if (clone.ok) {
      log(`已拉取 showcase @ ${BRANCH} (${repo})`)
      cloned = true
      break
    }
    log(
      `拉取失败${clone.timedOut ? '（超时）' : ''}，尝试下一个地址: ${repo}`,
      clone.out.slice(0, 200)
    )
  }

  if (!cloned) {
    log('所有候选地址均拉取失败，跳过本次集成（沿用上一版产物）')
    return
  }

  // 2. 安装依赖并构建
  const install = safeRun('npm ci --no-audit --no-fund', TMP_DIR, NPM_TIMEOUT_MS)
  if (!install.ok) {
    const fallback = safeRun('npm install --no-audit --no-fund', TMP_DIR, NPM_TIMEOUT_MS)
    if (!fallback.ok) {
      log('依赖安装失败，跳过本次集成（沿用上一版产物）')
      log(fallback.out.slice(0, 400))
      return
    }
  }

  const build = safeRun('npm run build', TMP_DIR, NPM_TIMEOUT_MS)
  if (!build.ok) {
    log('构建 showcase 失败，跳过本次集成（沿用上一版产物）')
    log(build.out.slice(0, 400))
    return
  }

  const dist = join(TMP_DIR, 'dist')
  if (!existsSync(join(dist, 'index.html'))) {
    log('showcase 产物缺少 index.html，跳过本次集成')
    return
  }

  // 3. 合入主站 dist/showcase/
  if (existsSync(OUT_DIR)) rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  cpSync(dist, OUT_DIR, { recursive: true })
  log(`已合入 ${OUT_DIR}`)

  // Use the same sidebar theme on the generated Catalog without duplicating PortalNav.
  const entry = join(OUT_DIR, 'index.html')
  const html = readFileSync(entry, 'utf8')
  writeFileSync(entry, html.replace('</head>', '<link rel="stylesheet" href="/portal/dashboard/font.css"><link rel="stylesheet" href="/portal/dashboard/catalog-b1.css?v=1">' + guideAssets + '</head>'))
  const files = readdirSync(OUT_DIR, { recursive: true }).filter((f) => typeof f === 'string')
  log(`产物文件数: ${files.length}`)

  // 4. 清理临时目录
  rmSync(TMP_DIR, { recursive: true, force: true })
}

main()

