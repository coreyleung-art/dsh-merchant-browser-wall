const port = process.argv[2]
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity/pc/merchant/discount/create'))
if (!page) throw new Error('no create page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const evalJs = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 30000 })).result?.result?.value
const click = text => evalJs(`(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,div'))) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      if (node.tagName === 'BUTTON' || node.tagName === 'A') { node.click(); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const opened = await click('按名称添加')
await sleep(1500)
const info = await evalJs(`(() => ({ text: document.body.innerText.slice(-1200), inputs: Array.from(document.querySelectorAll('input')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => ({ placeholder: el.placeholder, value: el.value, type: el.type })), buttons: Array.from(document.querySelectorAll('button,span')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }).map(el => String(el.textContent || '').trim()).filter(t => t.length < 20).slice(-40) }))()`)
console.log(JSON.stringify({ opened, info }, null, 2).slice(0, 10000))
ws.close()
