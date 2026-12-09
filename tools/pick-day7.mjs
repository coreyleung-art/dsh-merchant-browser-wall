const list = await (await fetch('http://127.0.0.1:62120/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const click = await send('Runtime.evaluate', { expression: `(() => {
  const cell = Array.from(document.querySelectorAll('.roo-datepicker-body td')).find(el => String(el.textContent || '').trim() === '7' && el.getBoundingClientRect().width > 0);
  if (!cell) return { clicked: false };
  let node = cell;
  while (node) {
    const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
    if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
    node = node.parentElement;
  }
  cell.click();
  return { clicked: true, via: 'dom' };
})()`, returnByValue: true })
await new Promise(resolve => setTimeout(resolve, 1000))
const value = await send('Runtime.evaluate', { expression: `(() => { const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '结束时间'); return { value: input ? input.value : null, text: document.body.innerText.slice(-500) }; })()`, returnByValue: true })
console.log(JSON.stringify({ click: click.result?.result?.value, value: value.result?.result?.value }, null, 2).slice(0, 5000))
ws.close()
