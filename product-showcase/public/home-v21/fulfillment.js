(() => {
  const planner = document.getElementById('planner')
  const zh = document.documentElement.lang.startsWith('zh')
  const fields = Array.from(planner.querySelectorAll('input'))
  const meter = planner.querySelector('.meter')
  const result = planner.querySelector('output')
  const copy = planner.querySelector('.copy')
  const status = planner.querySelector('[role="status"]')
  const preview = planner.querySelector('textarea')
  const format = n => n.toLocaleString(zh ? 'zh-CN' : 'en-US')

  function calculate() {
    preview.hidden = true
    status.textContent = ''
    fields.forEach(field => field.setAttribute('aria-invalid', String(!field.validity.valid)))
    const invalid = fields.some(field => !field.validity.valid)
    copy.disabled = invalid
    if (invalid) {
      meter.hidden = true
      result.classList.add('alert')
      result.textContent = zh ? '请在每一栏填写 0 到 999,999 之间的整数。' :
        'Enter a whole number from 0 to 999,999 in each field.'
      return
    }
    const [stock, ...allocations] = fields.map(field => field.valueAsNumber)
    const needed = allocations.reduce((sum, n) => sum + n, 0)
    const balance = stock - needed
    // Only show proportions of available stock when the allocation fits.
    meter.hidden = balance < 0 || stock === 0
    allocations.forEach((n, i) => {
      meter.children[i].style.width = stock && balance >= 0 ? (100 * n / stock) + '%' : '0%'
    })
    result.classList.toggle('alert', balance < 0)
    if (zh) {
      const note = balance < 0 ? '还缺 ' + format(-balance) + ' 件' :
        balance > 0 ? '剩余 ' + format(balance) + ' 件可分配' : '剩余 0 件'
      result.textContent = '共需 ' + format(needed) + ' 件，' + note
    } else {
      const note = balance < 0 ? format(-balance) + ' short' : format(balance) + ' left to allocate'
      result.textContent = format(needed) + ' needed · ' + note
    }
  }

  planner.addEventListener('input', calculate)
  planner.querySelector('.reset').addEventListener('click', () => {
    fields.forEach(field => { field.value = field.defaultValue })
    calculate()
  })
  copy.addEventListener('click', async () => {
    calculate()
    if (copy.disabled) return
    const text = [
      zh ? '周边分配草案' : 'Merchandise allocation draft',
      ...fields.map(field => field.labels[0].querySelector('span').textContent + ' — ' + format(field.valueAsNumber)),
      result.textContent
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      status.textContent = zh ? '已复制分配草案，可以粘贴到询价邮件中。' :
        'Plan copied. Paste it into your project inquiry.'
    } catch {
      preview.value = text
      preview.hidden = false
      preview.focus()
      preview.select()
      status.textContent = zh ? '请手动复制下方草案。' : 'Select and copy the plan below.'
    }
  })
  calculate()
  planner.querySelector('.interactive').hidden = false
})()
