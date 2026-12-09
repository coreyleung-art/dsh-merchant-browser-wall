const port = process.argv[2]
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
const click = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a'))) {
    if (String(el.textContent || '').trim() !== '消费记录') continue;
    const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
      if (typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click' }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(6000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ url: location.href, text: document.body.innerText.slice(0, 3000), tables: Array.from(document.querySelectorAll('table')).map(table => table.innerText.slice(0, 1200)), buttons: Array.from(document.querySelectorAll('button,span,a')).filter(el => el.getBoundingClientRect().width > 0).map(el => String(el.textContent || '').trim()).filter(t => /今天|昨日|近7|消费|预算|消耗|花费|余额/.test(t) && t.length < 40).slice(0, 60) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value }, null, 2).slice(0, 16000))
ws.close()
