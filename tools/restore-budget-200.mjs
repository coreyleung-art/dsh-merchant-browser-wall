const port = process.argv[2] || '59954'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && /waimaieapp\.meituan\.com\/ad\//.test(item.url))
if (!page) throw new Error('no promotion page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const clickText = async text => {
  const result = await send('Runtime.evaluate', { expression: `(() => {
    for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
      if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
      const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
      let node = el;
      while (node) {
        const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
        if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
        node = node.parentElement;
      }
      if (typeof el.click === 'function') { el.click(); return { clicked: true, via: 'click' }; }
    }
    return { clicked: false };
  })()`, returnByValue: true })
  return result.result?.result?.value || { clicked: false }
}
const hasInput = async () => {
  const r = await send('Runtime.evaluate', { expression: `!!Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0)`, returnByValue: true })
  return r.result?.result?.value === true
}
if (!(await hasInput())) {
  await clickText('一站式推广')
  await sleep(8000)
}
if (!(await hasInput())) {
  await clickText('每日预算')
  await sleep(1000)
}
const open = await send('Runtime.evaluate', { expression: `(() => {
  const el = document.querySelector('.daily-budget-right-new') || document.querySelector('.daily-budget-arrow');
  if (!el) return { clicked: false };
  let node = el;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true }; }
    node = node.parentElement;
  }
  if (typeof el.click === 'function') { el.click(); return { clicked: true }; }
  return { clicked: false };
})()`, returnByValue: true })
await sleep(1500)
const fill = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入金额' && el.getBoundingClientRect().width > 0);
  if (!input) return { filled: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '200');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { filled: true, value: input.value };
})()`, returnByValue: true })
await sleep(500)
const update = await send('Runtime.evaluate', { expression: `(() => {
  const buttons = Array.from(document.querySelectorAll('div,span,button')).filter(el => String(el.textContent || '').trim() === '立即更新' && el.getBoundingClientRect().width > 0);
  const out = [];
  for (const el of buttons) {
    let clicked = false;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); clicked = true; break; }
      node = node.parentElement;
    }
    if (!clicked && typeof el.click === 'function') { el.click(); clicked = true; }
    out.push(clicked);
  }
  return { count: buttons.length, out };
})()`, returnByValue: true })
await sleep(7000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ budget: String(document.querySelector('.daily-budget-right-new')?.textContent || ''), text: document.body.innerText.slice(-300) }))()`, returnByValue: true })
console.log(JSON.stringify({ open: open.result?.result?.value, fill: fill.result?.result?.value, update: update.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 5000))
ws.close()
