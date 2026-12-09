const port = process.argv[2] || '49900'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(() => {
  const out = [];
  for (const el of Array.from(document.querySelectorAll('a,button,[role="button"],span,div'))) {
    if (el.children.length > 2) continue;
    const text = String(el.textContent || '').trim();
    if (!/活动|营销|折扣|优惠/.test(text)) continue;
    if (text.length > 40) continue;
    out.push({ tag: el.tagName, text, href: el.href || '', id: el.id || '', cls: String(el.className || '').slice(0, 100) });
  }
  return out.slice(0, 100);
})()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
