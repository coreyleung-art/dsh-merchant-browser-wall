const list = await (await fetch('http://127.0.0.1:63042/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `(() => ({
  hasProduct: document.body.innerText.includes('暖冬烟火'),
  buttons: Array.from(document.querySelectorAll('button')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => String(el.textContent || '').trim()),
  checks: Array.from(document.querySelectorAll('input[type=checkbox]')).map(el => ({ checked: el.checked, rect: el.getBoundingClientRect().toJSON() })).slice(0, 10),
  textStart: document.body.innerText.slice(0, 900)
}))()`, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 6000))
ws.close()
