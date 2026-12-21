(() => {
  const params = new URLSearchParams(location.search)
  const zh = params.get('lang') === 'zh'
  const local = (en, cn) => zh ? cn : en
  const topic = params.get('topic')
  const preset = new Map([
    ['event', ['Campus recruiting event', '校招活动', 'City, date, expected attendance and the support you need', '城市、日期、预计人数和希望我们负责的环节']],
    ['keyboard', ['Mini keyboard workshop', '迷你键盘工作坊', 'City, date, number of guests and time per session', '城市、日期、参加人数和每场时长']],
    ['squishy', ['Squishy Lab team workshop', '团队解压球工作坊', 'Location, date, group size and the space available', '地点、日期、团队人数和场地条件']],
    ['distribution', ['On-site merchandise pickup', '周边现场发放', 'Venue, event date, available stock and expected pickups', '地点、活动日期、可用库存和预计领取人数']],
    ['content', ['Employer branding campaign', '雇主品牌内容', 'Target roles, channels, languages and launch date', '目标岗位、发布平台、语言和上线时间']],
    ['fulfillment', ['Merchandise delivery plan', '周边分发方案', 'Units per city, individual deliveries and required arrival dates. Please leave out names and home addresses.', '各城市数量、个人寄送份数和最晚到货日。无需提供收件人姓名或住址。']],
    ['swag', ['Custom merchandise', '企业周边定制', 'Product, quantity, budget per person and delivery date', '产品、数量、人均预算和收货日期']],
    ['quant', ['Quant recruiting program', '量化招聘推广', 'Hiring goals, locations, event dates and estimated headcount', '招聘目标、活动城市、日期和预计人数']]
  ]).get(topic)
  const form = document.querySelector('form')
  const subject = form.elements.subject
  const details = form.elements.body
  const status = form.querySelector('[role="status"]')
  const copy = form.querySelector('[type="button"]')
  const preview = form.querySelector('[readonly]')
  const attr = document.documentElement.dataset.campaignChannel
  if (zh) {
    document.documentElement.lang = 'zh-Hans'
    document.querySelector('h1').textContent = '联系我们'
    document.querySelector('header > a:last-child').textContent = '← 首页'
    // referral.js may have expanded the link to an absolute URL with a campaign query.
    const work = Array.from(document.querySelectorAll('main a[href]')).find(
      link => link.origin === location.origin && link.pathname === '/quant-finance/'
    )
    if (work) {
      work.textContent = '量化行业服务和案例 ↗'
      work.pathname = '/zh/quant-finance/'
    }
    form.querySelectorAll('label')[0].firstChild.textContent = '项目主题'
    form.querySelectorAll('label')[1].firstChild.textContent = '项目需求'
    subject.placeholder = '希望我们协助什么项目？'
    details.placeholder = '请说明目标人群、时间和预算。'
    form.querySelector('.contact-link').firstChild.textContent = '打开邮件草稿 '
    copy.textContent = '复制需求'
    preview.setAttribute('aria-label','项目需求全文')
    form.querySelector('.note').textContent = '请在邮箱中核对并发送，或复制需求后自行发送。'
  }
  const plain = (value) => value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,120)
  if (preset) {
    subject.value = local(preset[0],preset[1])
    details.placeholder = local(preset[2],preset[3])
  } else {
    subject.value = plain(params.get('subject') || '')
  }
  function message() {
    return details.value.trim() + (attr ? '\n\n' + local('Source · ','来源 · ') + attr : '')
  }
  function manual() {
    preview.hidden = false
    preview.value = subject.value.trim() + '\n\n' + message()
    preview.select()
    status.textContent = local('Copy the text below and email it to info@cyndiglobal.com.', '请复制下方内容，发送至 info@cyndiglobal.com。')
  }
  function valid() {
    for (const field of [subject, details]) field.setCustomValidity(field.value.trim() ? '' : local('Please fill in this field.', '请填写此项。'))
    return form.reportValidity()
  }
  form.addEventListener('input', () => {
    subject.setCustomValidity('')
    details.setCustomValidity('')
    status.textContent = ''
    preview.hidden = true
  })
  copy.hidden = false
  copy.addEventListener('click', async () => {
    if (!valid()) return
    try {
      await navigator.clipboard.writeText(subject.value.trim() + '\n\n' + message())
      status.textContent = local('Project details copied. Email them to info@cyndiglobal.com.', '已复制，请发送到 info@cyndiglobal.com。')
    } catch { manual() }
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (!valid()) return
    const url = 'mailto:info@cyndiglobal.com?subject=' + encodeURIComponent(plain(subject.value)) + '&body=' + encodeURIComponent(message())
    if (url.length > 1900) return manual()
    status.textContent = local('Send the draft in your email app. If it didn’t open, choose Copy details.', '请在邮箱中发送。若未打开邮箱，请点击“复制需求”。')
    location.href = url
  })
})()
