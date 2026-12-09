const list = await (await fetch('http://127.0.0.1:63042/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const click = await send('Runtime.evaluate', { expression: `(() => {
  const option = Array.from(document.querySelectorAll('a.roo-selector-option-item')).find(el => String(el.textContent || '').includes('暖冬烟火'));
  if (!option) return { clicked: false };
  let node = option;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
    node = node.parentElement;
  }
  option.click();
  return { clicked: true, via: 'dom' };
})()`, returnByValue: true })
await new Promise(resolve => setTimeout(resolve, 3500))
const info = await send('Runtime.evaluate', { expression: `({ body: document.body.innerText.slice(-1000), checks: Array.from(document.querySelectorAll('input[type=checkbox]')).filter(el => el.getBoundingClientRect().width > 0).length })`, returnByValue: true })
console.log(JSON.stringify({ click: click.result?.result?.value, info: info.result?.result?.value }, null, 2).slice(0, 6000))
ws.close()
