const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && !item.url.includes('/imworkbench/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params.request || {}
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && /activity|discount|promotion/i.test(String(req.url || ''))) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 2500) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Network.enable')
await send('Page.enable')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const click = text => send('Runtime.evaluate', { expression: `(() => {
  const els = Array.from(document.querySelectorAll('span,div,a,button'));
  for (const el of els) {
    if (el.children.length !== 0) continue;
    if (String(el.textContent || '').trim() !== ${JSON.stringify(text)}) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return true; }
      if (node.tagName === 'A' || node.tagName === 'BUTTON') { node.click(); return true; }
      node = node.parentElement;
    }
  }
  return false;
})()`, returnByValue: true })
await send('Page.navigate', { url: 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/discount/list?wmPoiId=28964828&acctId=246475746' })
await sleep(10000)
const before = await send('Runtime.evaluate', { expression: '({url:location.href,text:document.body.innerText.slice(-1200)})', returnByValue: true })
const clicked = await click('编辑')
await sleep(8000)
const after = await send('Runtime.evaluate', { expression: '({url:location.href,text:document.body.innerText.slice(-1600)})', returnByValue: true })
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
console.log(JSON.stringify({ clicked: clicked.result?.result?.value, before: before.result?.result?.value, after: after.result?.result?.value, requests, targets: targets.filter(t => t.type === 'page').map(t => t.url) }, null, 2).slice(0, 18000))
ws.close()
