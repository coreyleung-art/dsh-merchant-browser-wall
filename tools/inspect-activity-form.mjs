const port = process.argv[2] || '56983'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity/pc/merchant/discount/create'))
if (!page) throw new Error('no discount create page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  const inputs = Array.from(document.querySelectorAll('input,textarea,select')).filter(visible).map(el => ({ tag: el.tagName, type: el.type, placeholder: el.placeholder, value: el.value, name: el.name, cls: String(el.className || '').slice(0, 80) }));
  const buttons = Array.from(document.querySelectorAll('button,span,a')).filter(visible).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim().slice(0, 40), cls: String(el.className || '').slice(0, 80) })).filter(x => /创建|添加|商品|确定|取消|协议|同意|折扣|选择|保存/.test(x.text));
  const labels = Array.from(document.querySelectorAll('label,div,span')).filter(visible).map(el => String(el.textContent || '').trim()).filter(t => /活动名称|活动日期|周期|生效时段|面向用户|自动延期|折扣|协议/.test(t) && t.length < 120).slice(0, 40);
  return { url: location.href, inputs, buttons, labels };
})()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
