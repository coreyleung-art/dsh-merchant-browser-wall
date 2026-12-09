const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && /onestop\/pages\/onestop/.test(item.url))
if (!page) throw new Error('no onestop page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const result = await send('Runtime.evaluate', { expression: `(() => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 };
  const items = [];
  for (const el of Array.from(document.querySelectorAll('button,span,div,a'))) {
    const text = String(el.textContent || '').trim();
    if (!/预算|调整|修改|编辑/.test(text) || text.length > 50 || !visible(el)) continue;
    items.push({ tag: el.tagName, text, cls: String(el.className || '').slice(0, 100), outer: el.outerHTML.slice(0, 320) });
  }
  return items.slice(0, 60);
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 14000))
ws.close()
