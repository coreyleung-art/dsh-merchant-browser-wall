const port = 9333
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('127.0.0.1:57350'))
if (!page) throw new Error('no dsh page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await sleep(6000)
const before = await send('Runtime.evaluate', { expression: '({url:location.href,text:document.body.innerText.slice(0,1200)})', returnByValue: true })
const click = await send('Runtime.evaluate', { expression: `(() => {
  const els = Array.from(document.querySelectorAll('button,span,div,a'));
  for (const el of els) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== '数据视图') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      if (node.tagName === 'BUTTON' || node.tagName === 'A') { node.click(); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`, returnByValue: true })
await sleep(5000)
const after = await send('Runtime.evaluate', { expression: '({url:location.href,text:document.body.innerText.slice(-2500)})', returnByValue: true })
const shot = await send('Page.captureScreenshot', { format: 'png' })
const fs = await import('node:fs')
fs.writeFileSync('merchant-browser-wall/dev-artifacts/data-view.png', Buffer.from(shot.result.data, 'base64'))
console.log(JSON.stringify({ before: before.result?.result?.value, clicked: click.result?.result?.value, after: after.result?.result?.value }, null, 2).slice(0, 8000))
ws.close()
