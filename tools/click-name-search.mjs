const list = await (await fetch('http://127.0.0.1:63042/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== '搜索') continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`, returnByValue: true })
await new Promise(resolve => setTimeout(resolve, 4500))
const info = await send('Runtime.evaluate', { expression: `({ body: document.body.innerText.slice(-700), checks: Array.from(document.querySelectorAll('input[type=checkbox]')).filter(el => el.getBoundingClientRect().width > 0).length, inputs: Array.from(document.querySelectorAll('input')).filter(el => el.getBoundingClientRect().width > 0).map(el => ({ placeholder: el.placeholder, value: el.value })) })`, returnByValue: true })
console.log(JSON.stringify({ click: click.result?.result?.value, info: info.result?.result?.value }, null, 2).slice(0, 6000))
ws.close()
