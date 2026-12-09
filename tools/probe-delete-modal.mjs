const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/reuse/sc/product/page/list'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const r = await send('Runtime.evaluate', { expression: `(() => ({
  text: document.body.innerText.slice(-2200),
  buttons: Array.from(document.querySelectorAll('button,span,div')).filter(el => {
    const t = String(el.textContent || '').trim();
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && t.length < 10 && /删除|确认|确定|取消|回收/.test(t);
  }).slice(0, 60).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim(), cls: String(el.className || '') }))
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(r.result?.result?.value, null, 2).slice(0, 12000))
ws.close()
