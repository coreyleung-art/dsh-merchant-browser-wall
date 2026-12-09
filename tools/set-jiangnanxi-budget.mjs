const port = process.argv[2] || '61223'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && /onestop\/pages\/onestop/.test(item.url))
if (!page) throw new Error('no onestop page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const fill = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
  if (!input) return { filled: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '200');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { filled: true, value: input.value };
})()`, returnByValue: true, timeout: 30000 })
await sleep(500)
const click = await send('Runtime.evaluate', { expression: `(() => {
  const buttons = Array.from(document.querySelectorAll('button,div,span')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
  const el = buttons[0];
  if (!el) return { clicked: false, count: buttons.length };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
    if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
    node = node.parentElement;
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(6000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ text: document.body.innerText.slice(0, 1800), budget: Array.from(document.querySelectorAll('.daily-budget-right-new, .pc-budget-modal-content-input input')).map(el => ({ cls: String(el.className || ''), text: String(el.textContent || '').trim(), value: el.value || '' })) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ fill: fill.result?.result?.value, click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 8000))
ws.close()
