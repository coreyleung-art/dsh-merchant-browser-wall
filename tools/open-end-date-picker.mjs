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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const click = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间');
  if (!input) return { clicked: false };
  const key = Object.keys(input).find(k => k.startsWith('__reactProps'));
  const props = input[key];
  if (props && typeof props.onClick === 'function') props.onClick({ currentTarget: input, target: input });
  else input.click();
  return { clicked: true };
})()`, returnByValue: true, timeout: 30000 })
await sleep(1000)
const info = await send('Runtime.evaluate', { expression: `(() => ({
  text: document.body.innerText.slice(-1200),
  cells: Array.from(document.querySelectorAll('td,div,span')).filter(el => el.getBoundingClientRect().width > 0 && /^\\d{1,2}$/.test(String(el.textContent || '').trim())).map(el => ({ text: String(el.textContent || '').trim(), cls: String(el.className || '').slice(0, 60) })).slice(0, 80),
  buttons: Array.from(document.querySelectorAll('button,span')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /今天|确定|取消|11月|2026/.test(t) && t.length < 30).slice(0, 30)
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 12000))
ws.close()
