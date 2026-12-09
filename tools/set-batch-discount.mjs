const list = await (await fetch('http://127.0.0.1:63042/json/list')).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/discount/create'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const evalJs = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 30000 })).result?.result?.value
const click = text => evalJs(`(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,div,label'))) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      if (node.tagName === 'BUTTON' || node.tagName === 'A' || node.tagName === 'LABEL') { node.click(); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`)
const filled = await evalJs(`(() => {
  const input = Array.from(document.querySelectorAll('input')).find(el => el.placeholder === '请输入0.01~9.99');
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '5');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`)
await new Promise(resolve => setTimeout(resolve, 500))
const confirmed = await click('确 定')
await new Promise(resolve => setTimeout(resolve, 2000))
const state = await evalJs(`({ body: document.body.innerText.slice(0, 1400), hasPrice: document.body.innerText.includes('¥ 294') })`)
console.log(JSON.stringify({ filled, confirmed, state }, null, 2).slice(0, 6000))
ws.close()
