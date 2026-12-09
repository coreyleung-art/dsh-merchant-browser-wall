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
  const cells = Array.from(document.querySelectorAll('td,div,span')).filter(el => {
    const text = String(el.textContent || '').trim();
    const cls = String(el.className || '');
    const r = el.getBoundingClientRect();
    return text === '7' && /\\bday\\b/.test(cls) && !/old|disabled/.test(cls) && r.width > 0 && r.height > 0;
  });
  const cell = cells[0];
  if (!cell) return { clicked: false };
  let node = cell;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, text: String(cell.textContent || '').trim() }; }
    node = node.parentElement;
  }
  return { clicked: false, found: cells.length };
})()`, returnByValue: true, timeout: 30000 })
await sleep(1500)
const info = await send('Runtime.evaluate', { expression: `(() => ({ inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ placeholder: el.placeholder, value: el.value })), text: document.body.innerText.slice(-500) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 6000))
ws.close()
