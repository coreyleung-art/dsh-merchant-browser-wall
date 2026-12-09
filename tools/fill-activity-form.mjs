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
const fill = await send('Runtime.evaluate', { expression: `(() => {
  const setNative = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const end = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间');
  if (end) setNative(end, '2026-11-07');
  const type = Array.from(document.querySelectorAll('span,div,label')).find(el => String(el.textContent || '').trim() === 'SKU码/货号' && el.getBoundingClientRect().width > 0);
  if (type) {
    let node = type;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); break; }
      node = node.parentElement;
    }
  }
  return { end: end ? end.value : null };
})()`, returnByValue: true, timeout: 30000 })
await sleep(800)
const fillSearch = await send('Runtime.evaluate', { expression: `(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder && el.placeholder.includes('精准搜索'));
  if (!input) return { filled: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '47350976823');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new Event('blur', { bubbles: true }));
  return { filled: true, value: input.value };
})()`, returnByValue: true, timeout: 30000 })
await sleep(500)
const search = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a'))) {
    if (String(el.textContent || '').trim() !== '搜索') continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true }; }
      if (node.tagName === 'BUTTON' && typeof node.click === 'function') { node.click(); return { clicked: true }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(5000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ text: document.body.innerText.slice(-1600), inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ placeholder: el.placeholder, value: el.value })) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ fill: fill.result?.result?.value, fillSearch: fillSearch.result?.result?.value, search: search.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 14000))
ws.close()
