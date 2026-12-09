const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/') && !/imworkbench/.test(item.url))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const result = await send('Runtime.evaluate', { expression: `(() => {
  const out = [];
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    let doc = null; try { doc = frame.contentDocument } catch {}
    if (!doc) continue;
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      if (String(el.textContent || '').trim() !== '新建单个商品') continue;
      if (el.children.length > 2) continue;
      let node = el; const chain = [];
      for (let i = 0; i < 4 && node; i += 1) { const key = Object.keys(node).find(k => k.startsWith('__reactProps')); chain.push({ tag: node.tagName, cls: String(node.className || '').slice(0, 100), hasProps: !!key, hasOnClick: !!(key && node[key] && typeof node[key].onClick === 'function'), text: String(node.textContent || '').trim().slice(0, 30) }); node = node.parentElement; }
      out.push(chain);
    }
  }
  return out;
})()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 8000))
ws.close()
