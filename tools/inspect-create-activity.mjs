const port = process.argv[2]
const url = 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/discount/create?wmPoiId=28964828&acctId=246475746&fromMode=2'
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws = new WebSocket(created.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await new Promise(resolve => setTimeout(resolve, 9000))
const r = await send('Runtime.evaluate', { expression: `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  return {
    url: location.href,
    text: document.body.innerText.slice(0, 2200),
    inputs: Array.from(document.querySelectorAll('input,textarea,select')).filter(visible).map(el => ({ tag: el.tagName, type: el.type, placeholder: el.placeholder, value: el.value, cls: String(el.className || '').slice(0, 60) })),
    buttons: Array.from(document.querySelectorAll('button,span,a')).filter(visible).map(el => String(el.textContent || '').trim()).filter(text => text && text.length < 30).slice(0, 80)
  };
})()`, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value || r, null, 2).slice(0, 10000))
ws.close()
