const port = process.argv[2] || '57379'
const url = 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/discount/create?wmPoiId=31891737&acctId=272513364&fromMode=2'
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws = new WebSocket(created.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await new Promise(resolve => setTimeout(resolve, 9000))
const expression = `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  const inputs = Array.from(document.querySelectorAll('input,textarea,select')).filter(visible).map(el => ({ tag: el.tagName, type: el.type, placeholder: el.placeholder, value: el.value, cls: String(el.className || '').slice(0, 80) }));
  const buttons = Array.from(document.querySelectorAll('button,span,a')).filter(visible).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim().slice(0, 40) })).filter(x => /创建|添加|商品|确定|取消|协议|同意|折扣|选择|保存/.test(x.text));
  return { url: location.href, title: document.title, text: document.body.innerText.slice(0, 1200), inputs, buttons };
})()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
