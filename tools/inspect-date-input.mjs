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
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间');
  if (!input) return { found: false };
  const key = Object.keys(input).find(k => k.startsWith('__reactProps'));
  const props = key ? input[key] : null;
  return { found: true, keys: Object.keys(input), propsKey: key, propNames: props ? Object.keys(props) : [], value: input.value, outer: input.outerHTML.slice(0, 400) };
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
