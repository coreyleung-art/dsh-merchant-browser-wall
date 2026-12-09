const port = process.argv[2] || '62120'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `(() => ({
  text: document.body.innerText.slice(-1600),
  inputs: Array.from(document.querySelectorAll('input')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => ({ placeholder: el.placeholder, value: el.value })),
  modals: Array.from(document.querySelectorAll('[class*=modal],[class*=dialog]')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => ({ cls: String(el.className || '').slice(0, 80), text: String(el.textContent || '').trim().slice(0, 300) })).slice(-5)
}))()`, returnByValue: true })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 8000))
ws.close()
