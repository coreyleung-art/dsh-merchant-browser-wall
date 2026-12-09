const port = process.argv[2] || '63042'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `Array.from(document.querySelectorAll('*')).filter(el => String(el.textContent || '').includes('暖冬烟火')).map(el => ({ tag: el.tagName, cls: String(el.className || ''), text: String(el.textContent || '').trim().slice(0, 60), rect: el.getBoundingClientRect().toJSON(), parent: el.parentElement ? String(el.parentElement.className || '') : '' })).slice(0, 15)`, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 8000))
ws.close()
