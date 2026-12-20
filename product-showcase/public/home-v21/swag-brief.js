(() => {
  const form = document.getElementById('quote-form')
  const zh = document.documentElement.lang.startsWith('zh')
  const subject = zh ? '量化公司周边定制询价' : 'Custom merchandise quote request'
  const status = form.querySelector('.status')
  const preview = form.querySelector('.preview')
  const message = () => {
    const lines = [zh ? 'Cyndi Global 团队好，烦请按以下需求提供选品建议与报价。' :
      'Hi Cyndi Global,\n\nCould you recommend products and share a quote for this project?', '']
    for (const field of form.querySelectorAll('[name]')) {
      if (field.value.trim()) {
        const label = field.labels[0].firstChild.textContent
        lines.push(label + (zh ? '：' : ': ') + field.value.trim())
      }
    }
    const channel = document.documentElement.dataset.campaignChannel
    if (channel) lines.push('', (zh ? '来源 · ' : 'Source · ') + channel)
    return lines.join('\n')
  }
  function show(text) {
    preview.hidden = false
    preview.value = text
    preview.select()
    status.textContent = zh ? '请复制下方内容，发送至 info@cyndiglobal.com。' :
      'Copy the text below into an email to info@cyndiglobal.com.'
  }
  form.addEventListener('input', () => {
    preview.hidden = true
    status.textContent = ''
  })
  form.querySelector('.copy-btn').addEventListener('click', async () => {
    if (!form.reportValidity()) return
    const body = message()
    try {
      await navigator.clipboard.writeText(body)
      status.textContent = zh ? '询价内容已复制，尚未发送。' : 'Request copied. No email has been sent.'
    } catch {
      show(body)
    }
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const body = message()
    const link = 'mailto:info@cyndiglobal.com?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)
    if (link.length > 1900) {
      show(body)
      return
    }
    status.textContent = zh ? '请在邮箱中确认并发送。若邮箱没有打开，请点击“复制询价内容”。' :
      'Review and send in your email app. If it didn’t open, use Copy request.'
    location.href = link
  })
  form.hidden = false
})()
