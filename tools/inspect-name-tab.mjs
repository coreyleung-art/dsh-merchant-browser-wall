const list = await (await fetch('http://127.0.0.1:63042/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `Array.from(document.querySelectorAll('*')).filter(el => String(el.textContent || '').trim() === '商品名称').map(el => ({ tag: el.tagName, cls: String(el.className || ''), parent: el.parentElement ? { tag: el.parentElement.tagName, cls: String(el.parentElement.className || ''), text: String(el.parentElement.textContent || '').trim().slice(0, 80) } : null })).slice(0, 10)`, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2))
ws.close()
