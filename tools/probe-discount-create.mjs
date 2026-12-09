const port = process.argv[2] || '56983'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity/pc/merchant/discount'))
if (!page) throw new Error('no discount page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params?.request || {}
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && /shangoue|marketing|activity|promotion|discount/i.test(req.url)) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 1500) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await send('Network.enable')
const clicked = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('button,span,a,[role="button"]'))) {
    const text = String(el.textContent || '').trim();
    if (text !== '创建折扣活动') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react', text }; }
      if (node.tagName === 'BUTTON' && typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click', text }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(8000)
const info = await send('Runtime.evaluate', { expression: `(() => ({ url: location.href, text: document.body.innerText.slice(0, 2600), buttons: Array.from(document.querySelectorAll('button,span')).map(e => String(e.textContent || '').trim()).filter(t => /保存|创建|下一步|取消|活动名称|折扣|商品/.test(t) && t.length < 40).slice(0, 70) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ clicked: clicked.result?.result?.value, page: info.result?.result?.value, requests }, null, 2).slice(0, 22000))
ws.close()
