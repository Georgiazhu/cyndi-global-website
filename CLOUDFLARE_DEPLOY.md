# Cloudflare 部署与物流后台

物流查询页已经接入 Cloudflare Pages 项目 `cyndiglobal`，公开地址：

```text
https://www.cyndiglobal.com/catalog/logistics.html
```

后台编辑地址：

```text
https://www.cyndiglobal.com/admin/logistics.html
```

## 后台如何更新

1. 打开后台地址，输入 Cloudflare Pages 环境变量 `LOGISTICS_ADMIN_PASSWORD` 对应的密码。
2. 在“产品编号”中填写要编辑的编号，例如 `CY-THERMOS-001`。
3. 在 JSON 编辑区修改产品名称、物流状态、运输节点、仓库位置和 `warehouseImages`。
4. 点击“保存物流记录”，公开查询页会立即读取最新数据。

## 图片如何上传

1. 填写产品编号并一次选择多张仓库图片。
2. 点击“批量上传图片”，系统会把图片地址自动追加到当前 JSON 的 `warehouseImages` 数组。
3. 可以继续编辑每张图片的 `caption`、`captionZh` 和 `date`。
4. 点击“保存物流记录”。

每次最多上传 20 张；未启用 R2 时，每张图片最大 1.5MB，图片会单独保存到 D1 的 `logistics_media` 表，不会挤占物流 JSON 字段。启用 R2 后，图片会自动改存 R2，适合更大量的仓库图片。

## 绑定要求

- D1 数据库：`cyndi-logistics`，Pages 绑定名：`DB`。
- D1 图片表：`logistics_media`，迁移文件：`migrations/0002_logistics_media.sql`。
- R2 bucket（可选）：`cyndi-logistics-media`，Pages 绑定名：`MEDIA`。
- Pages Secret：`LOGISTICS_ADMIN_PASSWORD`。
- 物流表结构见 `migrations/0001_logistics_records.sql`，图片表结构见 `migrations/0002_logistics_media.sql`。

## 字段空间

物流记录使用 JSON 保存，除了 `productNo` 和 `productName` 外，可以继续增加任意对象、数组和自定义字段，例如订单、货物、报关、运输、联系人、文件和备注。后台已预留这些示例分组：`order`、`cargo`、`customs`、`transport`、`contacts`、`documents`、`notes`、`customFields`。单条记录建议控制在 1.9MB 以内；图片不要放进 JSON，直接使用批量上传按钮。

## 数据接口

公开查询：

```text
GET /api/logistics?productNo=CY-THERMOS-001
```

管理员保存记录：

```text
POST /api/admin/record
```

管理员上传图片：

```text
POST /api/admin/upload
```

后台页面已经封装这些接口，日常不需要手动调用 API。

## 密码管理

在 Cloudflare Dashboard 的 Pages 项目 `cyndiglobal` → Settings → Environment variables 中修改 `LOGISTICS_ADMIN_PASSWORD`。修改后重新部署一次 Pages 项目，使新密码生效。

## 客户账户与 Showcase 登录（`CUSTOMER_SESSION_SECRET`）

商城（`/shop`）和 Showcase（`/showcase/`）共用同一套客户账户（D1 `customers` 表，cookie `customer_session`）。每个人只看到自己下的订单。后台 `/admin/users.html`（原 Customers 与 Client users 两页合并，旧地址自动跳转）：一个人一行，管理客户公司（clients）、账户（邮箱 / 用户名 / 显示名 / 启用禁用、重置密码：由管理员输入新密码，服务器不生成也不显示密码）和公司内角色（邀请、改角色、停用、共享登录的到期与关闭）。

- **Pages Secret：`CUSTOMER_SESSION_SECRET`（必填）**。客户会话的签名密钥，没有任何兜底：缺了它，客户登录、注册、`/api/me`、我的订单、整个 Showcase 都会返回 503 `Customer sessions are not configured`（fail closed）。
  - 生成：`openssl rand -base64 48`。
  - 设置：Pages 项目 `cyndiglobal` → Settings → Environment variables → Production（Preview 也要单独设）→ 添加为 **Secret**。设置后重新部署一次才生效。
  - 更换密钥会让所有客户会话失效（需要重新登录），不影响密码。
- Showcase（`/showcase/`）与 Portal dashboard 共用同一个 `customer_session`：不再单独注册或二次登录。没有有效 session 时，Showcase 会跳转到 `/portal/login/?next=/showcase/`，登录成功后自动返回 Showcase。旧的 `showcase_access` 字段只用于显示角色，不再作为访问门槛。
- 可选：`CUSTOMER_PBKDF2_ITERATIONS`（默认且最大 100000，Cloudflare Workers 的 PBKDF2 上限；最小 10000）。新密码用 PBKDF2-SHA256，格式 `pbkdf2$<次数>$<salt>$<hash>`；旧的 SHA-256 哈希登录成功后自动升级。如果 Workers Free 计划登录时出现 CPU 超限（1102 错误），可以调低到 50000。
- 本地开发：在仓库根目录 `.dev.vars`（已被 `.gitignore` 忽略）写一行 `CUSTOMER_SESSION_SECRET=<随机串>`，然后重启 `wrangler pages dev`。
- 自助注册 / 忘记密码的邮箱验证码必须配置发信服务，否则接口会明确返回 503，前端不会假装“已发送”：
  - 推荐 Pages Secret：`RESEND_API_KEY`（Resend API Key）+ `EMAIL_FROM`（默认 `Cyndi Global <no-reply@cyndiglobal.com>`）。
  - 或用通用 JSON 邮件端点：`MAIL_API_URL` + `MAIL_API_KEY`。
  - 本地/测试可临时设置 `ALLOW_RESET_CODE_IN_RESPONSE=1`，验证码会显示在页面上；生产环境务必关闭。
- 迁移：`migrations/0011_customer_showcase_access.sql`（clients 表、customers 新增 `client_id` / `showcase_access` / `username`，把原 Showcase 的 HRT 账号复制成客户账户并保留原密码，回填 HRT 的 SC- 订单）。线上执行：

  ```bash
  npx wrangler d1 execute cyndi-logistics --remote --file=migrations/0011_customer_showcase_access.sql
  ```

  该文件只能执行一次（含 `ALTER TABLE ADD COLUMN`）。**必须先执行迁移，再部署新代码**，否则登录会因为缺列报错。
- 管理员会话 token 现在带 `aud:'admin'`，部署后所有已登录的管理员需要重新登录一次。


## 兑换门户（M3 个人链接 / M4 开放链接）的环境变量与迁移 0019

在 Cloudflare Pages 的环境变量里配置（Secret 用 Encrypt）。**不要把真实值写进仓库或 `.dev.vars` 以外的文件。**

| 变量 | 必需 | 作用 |
|---|---|---|
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | 公开链接（Public link，M4）**必需** | Cloudflare Turnstile 验证码。公开链接的邮箱验证要先过验证码，所以每个公开链接（包括旧的）都强制开启。缺少时，公开链接不能激活或恢复，访客看到"页面维护中"的提示而不是报错。 |
| `RESEND_API_KEY` + `EMAIL_FROM` | 发邮件必需 | 邀请邮件、订单回执、批准/拒绝、发货通知。缺少时邮件记为失败，业务不中断。 |
| `CUSTOMER_SESSION_SECRET` | 已有 | 客户登录。 |
| `AUDIT_IP_SECRET` | 可选 | 对 `CF-Connecting-IP` 做 HMAC 后写入审计和限流键；不设则审计里不存 IP 哈希，限流键用截断的 SHA-256。 |
| `REDEEM_PUBLIC_BASE_URL` | 可选 | 邮件里链接的域名（http/https 源），默认取请求域名。 |
| `REDEEM_MAIL_DAILY_LIMIT` | 可选 | 每个客户每天的邀请邮件上限，默认 500。 |
| `REDEEM_PENDING_DAYS` | 可选 | 待审批订单自动释放库存的天数，默认 14。 |
| `REDEEM_ONE_ORDER_PER_EMAIL` | 可选 | 开放链接"每个邮箱同时只能有一张有效订单"，默认开；设为 `0` 关闭。 |
| `REDEEM_MAIL_MODE=log` | **只用于本地** | 不真正发信，只在控制台打印邮件类型和收件人域名（公开链接的验证码也会打印一行 `code[log] …`，仅本地调试用）。**生产环境必须不设**，否则邮件会被静默吞掉。 |

本地测试：用 Cloudflare 公布的 Turnstile 测试密钥（`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA` 总是通过，`2x0000000000000000000000000000000AA` 总是失败）放在 `.dev.vars` 或 `wrangler pages dev --binding`，不要用于线上。

迁移 0019（只在 D1 Studio 里粘贴，**不要用 `--remote` 或 `migrations apply`**），顺序和说明写在各文件头：
`0019_redemption_hardening.sql`（A，整文件）→ `0019_redemption_hardening_columns.sql`（B，**一条一条粘**，`duplicate column name` 就跳过，粘完跑文件末尾的检查）→ `0019_redemption_hardening_finish.sql`（C，整文件）→ 部署新代码并验证 → `0019b_redemption_hardening_after_deploy.sql`（D 触发器，整文件，文件末尾有回滚段）。每个文件末尾都有一条只读检查，`found` 必须等于 `expected`。

## 发货单（Shipping order，订单号 `RDM-NNNNN`）与迁移 0029
客户在 Portal 的 Requisitions 页选货、填一个收件地址后生成发货单，库存立即预留；Cyndi 在后台 Logistics → Shipping orders 打印、填承运商和单号后发货，发货时库存才真正扣减。
| 变量 | 必需 | 作用 |
|---|---|---|
| `CYNDI_NOTIFY_EMAIL` | 可选 | Cyndi 收"有新发货单"提醒邮件的地址。在 Pages 控制台 Settings → Environment variables 里新增（Production 和 Preview 各自设置），值是一个普通邮箱地址。**不设或地址格式不对时，什么都不发**，只能在后台页面看到新单，创建发货单不受影响。邮件只含订单号、客户名、总件数、国家和城市，不含街道地址和电话。每张单只发一次，不受"每个邮箱每天 3 封"的限制，但仍计入 `REDEEM_MAIL_DAILY_LIMIT` 的每日总量。 |
| `RESEND_API_KEY` + `EMAIL_FROM` | 发邮件必需 | 同上一节。缺少时：发货单照常创建和发货，邮件记为失败。发货后给创建人的通知邮件（订单号、承运商、单号、链接、件数，不含地址）也靠它。 |
迁移 0029（只在 D1 Studio 里粘贴，**不要用 `--remote` 或 `migrations apply`**；没有新表，所以没有 A 部分）：
`0029_shipping_orders_columns.sql`（B，**一条一条粘**，`duplicate column name` 就跳过，粘完跑文件末尾的检查）→ `0029_shipping_orders_finish.sql`（C，整文件，可重复执行）。不粘也能用：代码首次访问时会自动补两列和一个唯一索引（只加不删，不改旧数据）。
## 个人链接活动（Personal links，Option B）与迁移 0030
客户在 Portal 的 Requisitions 页建"活动"：选商品、设截止日期和每人上限、粘贴或上传名单（每个活动最多 2000 人，每次粘贴或文件最多 1000 人）、发邀请邮件、手动提醒、撤销链接、换邮箱、导出 CSV、关闭活动。Cyndi 在后台 Logistics → Shipping orders 用 Type 筛选（Shipping order / Personal link / Open link / All）看到所有要发的 `RDM-` 订单，页头显示待发数量。
| 变量 | 必需 | 作用 |
|---|---|---|
| `PRIVACY_CONTACT_EMAIL` | 可选 | 收件人页面隐私说明和邀请邮件页脚里的联系邮箱（一个普通邮箱地址）。在 Pages 控制台 Settings → Environment variables 里新增（Production 和 Preview 各自设置）。**不设或格式不对时，隐私说明里不显示联系方式这一行**，其余内容照常显示。地址不写进代码。 |
| `RESEND_API_KEY` + `EMAIL_FROM` | 发邮件必需 | 同上一节。邀请、重发、提醒都计入 `REDEEM_MAIL_DAILY_LIMIT`。 |
说明：提醒只能由客户手动点按钮发送（没有定时任务）：只发给最后一封邮件超过 3 天、提醒不足 2 次、没有撤销、没有过期、没有下单的人。收件人的姓名、邮箱和地址目前**没有自动清除功能**，会一直保存（清除功能未做）。
迁移 0030（只在 D1 Studio 里粘贴，**不要用 `--remote` 或 `migrations apply`**；没有新表，所以没有 A 部分）：
`0030_personal_links_columns.sql`（B，六条 `ALTER`，**一条一条粘**，`duplicate column name` 就跳过，粘完跑文件末尾的检查）→ `0030_personal_links_finish.sql`（C，只读检查，可重复执行）。不粘也能用：代码首次访问时会自动补六列（只加不删，不改旧数据）。
## 公开链接（Public link，Option B）与迁移 0031
客户在 Portal 的 Requisitions 页建"公开链接"：一个共享链接，访客先填姓名和邮箱、过验证码、输入邮件里的 6 位验证码（15 分钟有效，最多试 5 次，60 秒后可重发），验证通过后才能选货和填地址；每张申请都要客户批准后才到 Cyndi。创建人自己选：等待批准的保留时间（3、7 或 14 天，默认 7）、每张单最多件数（1 到 100，默认 5）、整个链接的总件数上限和总订单上限（都可不填）、截止日期、允许的国家。申请人批准前可以自己取消，释放库存。客户可以单个或批量（每次最多 10 张，只能选预设原因）批准或拒绝，导出申请 CSV（不含街道、电话、邮编）。Cyndi 在 Logistics → Shipping orders 用 Type 筛选 Open link：**还在等客户批准的申请不会出现在 Cyndi 的待发列表里**。
| 变量 | 必需 | 作用 |
|---|---|---|
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | **必需** | 见上面的表。没有它，公开链接不能上线。 |
| `RESEND_API_KEY` + `EMAIL_FROM` | **必需** | 验证码邮件、申请通知（发给有批准权限的成员）、3 天提醒、到期前 3 天提醒、被拒绝/取消通知。缺少时验证码发不出去，访客看到"邮件暂时不可用"。 |
| `REDEEM_CODE_MAIL_DAILY_LIMIT` | 可选 | 验证码邮件每天的总量上限（独立于邀请邮件的 `REDEEM_MAIL_DAILY_LIMIT`）。 |
| `PRIVACY_CONTACT_EMAIL` | 可选 | 同上一节：不设时隐私说明里不显示联系方式这一行。 |
说明：提醒和到期通知没有定时任务，只在客户打开审批列表或管理员后台刷新时顺带发送（每次最多 10 封，同一张单每种邮件只发一次）。申请人的姓名、邮箱和地址目前**没有自动清除功能**，会一直保存。没有"异常流量自动暂停"。
迁移 0031（只在 D1 Studio 里粘贴，**不要用 `--remote` 或 `migrations apply`**），三部分按顺序：
1. `0031_public_link_tables.sql`（A，整文件，可重复执行；新表 `redemption_email_checks`，只存哈希，不存邮箱和验证码明文）。
2. `0031_public_link_columns.sql`（B，五条 `ALTER`，**一条一条粘**，`duplicate column name` 就跳过）。
3. `0031_public_link_finish.sql`（C，整文件，可重复执行；建唯一索引 `ux_claims_email_key`，文件末尾的检查 `found` 必须等于 `expected`）。
不粘也能用：代码首次访问时会自动补表、五列和索引（只加不删，不改旧数据）。回滚：C 文件头有 `DROP INDEX` 一行。
## 客户用户邀请（P3：`/api/client/users`、`/api/admin/client-users`、`/api/public/invite`）

邀请和重置访问的链接由服务器发邮件，令牌只存哈希，页面和接口都不会显示链接。上线前在 Cloudflare Pages 的环境变量里确认：

| 变量 | 必需 | 作用 |
|---|---|---|
| `REDEEM_PUBLIC_BASE_URL` | **必需**（生产） | 邀请链接的站点地址（`https://…`）。没配置时，非本机请求创建邀请会得到 503 `NOT_CONFIGURED`：服务器不会用请求头里的 Host 拼链接。 |
| `RESEND_API_KEY` + `EMAIL_FROM` | 必需 | 发邀请邮件。没配置时邀请照样创建，响应里 `mailSent:false`，配置好后用"重发"。 |
| `AUDIT_IP_SECRET` | 建议 | 审计行和限流键里的 IP 哈希密钥；不设则审计 `ip_hash` 为空。 |
| `REDEEM_MAIL_MODE=log` | **只用于本地** | 不发邮件，只在控制台打印邮件类型、收件人域名，以及一行 `invite[log] … link=…`（本地调试用的一次性链接）。生产环境必须不设。 |

顺序：粘贴 0020 A、B、C → 部署代码并检查 `GET /api/client/me` → 粘贴 `0020b_tenancy_after_deploy.sql`（最后一位 `client_admin` 的后备触发器）。

> **Migration number collision.** Two published migrations use the same numbers (`0019_showcase_hidden.sql`, `0020_showcase_compact.sql`: each adds one column to `showcase_products` and is replayed automatically at run time; paste them only if the column is missing). Our `0019_redemption_hardening*` and `0020_tenancy*` files are different files: always refer to them by full name. New migrations start at 0022.
