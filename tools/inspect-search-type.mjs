const port = process.argv[2] || '57379'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity/pc/merchant/discount/create'))
if (!page) throw new Error('no create page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const result = await send('Runtime.evaluate', { expression: `(() => {
  return Array.from(document.querySelectorAll('*')).filter(el => {
    const text = String(el.textContent || '').trim();
    return ['UPC编码', 'SKU码/货号', '商品名称'].includes(text) && el.children.length === 0;
  }).map(el => ({ text: String(el.textContent || '').trim(), tag: el.tagName, cls: String(el.className || '').slice(0, 120), parentCls: String(el.parentElement?.className || '').slice(0, 120), outer: el.outerHTML.slice(0, 300) }));
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
