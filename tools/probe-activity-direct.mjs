const port = process.argv[2] || '56983'
const url = 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/entry?wmPoiId=31891737&region_version=1770285333&acctId=272513364&acctType=200&poiCount=1&brandId=100097303'
const created = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' })).json()
const ws = new WebSocket(created.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const requests = []
ws.onmessage = event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Network.requestWillBeSent') {
    const req = m.params?.request || {}
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && /shangoue|marketing|activity|promotion/i.test(req.url)) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 1200) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await send('Network.enable')
await sleep(8000)
const before = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  text: document.body.innerText.slice(0, 1200),
  newButtons: Array.from(document.querySelectorAll('span,button,a')).filter(e => /新建/.test(String(e.textContent || ''))).map(e => { const r = e.getBoundingClientRect(); return { text: String(e.textContent || '').trim().slice(0, 20), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), cls: String(e.className || '') } }).slice(0, 20)
}))()`, returnByValue: true, timeout: 30000 })
const clicked = await send('Runtime.evaluate', { expression: `(() => {
  for (const el of Array.from(document.querySelectorAll('span,button,a'))) {
    if (!/新建/.test(String(el.textContent || '').trim())) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react', text: String(el.textContent || '').trim() }; }
      if (node.tagName === 'BUTTON' && typeof node.click === 'function') { node.click(); return { clicked: true, via: 'click', text: String(el.textContent || '').trim() }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(6000)
const after = await send('Runtime.evaluate', { expression: `(() => ({ url: location.href, text: document.body.innerText.slice(-1500), buttons: Array.from(document.querySelectorAll('button,span')).map(e => String(e.textContent || '').trim()).filter(t => /保存|创建|下一步|取消|活动|折扣/.test(t) && t.length < 30).slice(0, 50) }))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ before: before.result?.result?.value, clicked: clicked.result?.result?.value, after: after.result?.result?.value, requests }, null, 2).slice(0, 20000))
ws.close()
