const port = process.argv[2]
const url = 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/discount/create?wmPoiId=28964828&acctId=246475746&fromMode=2'
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws = new WebSocket(created.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await new Promise(resolve => setTimeout(resolve, 9000))
const before = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间');
  if (!input) return { found: false };
  const key = Object.keys(input).find(k => k.startsWith('__reactProps'));
  return { found: true, type: input.type, value: input.value, readOnly: input.readOnly, disabled: input.disabled, cls: input.className, key, props: key ? Object.keys(input[key]) : [] };
})()`, returnByValue: true })
const clicked = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间');
  if (!input) return false;
  input.click();
  const r = input.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
})()`, returnByValue: true })
await new Promise(resolve => setTimeout(resolve, 1500))
const after = await send('Runtime.evaluate', { expression: `({ text: document.body.innerText.slice(-1200), calendars: Array.from(document.querySelectorAll('[class*=calendar],[class*=date],[class*=picker]')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => ({ cls: String(el.className || ''), text: String(el.textContent || '').trim().slice(0, 120) })).slice(-20) })`, returnByValue: true })
console.log(JSON.stringify({ before: before.result?.result?.value, clicked: clicked.result?.result?.value, after: after.result?.result?.value }, null, 2).slice(0, 10000))
ws.close()
