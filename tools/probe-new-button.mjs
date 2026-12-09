const port = process.argv[2] || '56983'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity')) || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(() => {
  const out = [];
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    const text = String(el.textContent || '').trim();
    if (!/新建/.test(text) || text.length > 20) continue;
    const rect = el.getBoundingClientRect();
    const key = Object.keys(el).find(k => k.startsWith('__reactProps'));
    const props = key ? el[key] : null;
    out.push({ tag: el.tagName, own, text, cls: String(el.className || '').slice(0, 80), rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) }, visible: rect.width > 0 && rect.height > 0, hasOnClick: !!(props && typeof props.onClick === 'function'), outer: el.outerHTML.slice(0, 240) });
  }
  return out.slice(0, 30);
})()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
