const port = process.argv[2] || '56983'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity')) || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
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
const expression = `(() => {
  for (const el of Array.from(document.querySelectorAll('button,a,span,[role="button"]'))) {
    const text = String(el.textContent || '').trim();
    if (text !== '新建') continue;
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, text, via: 'react' }; }
      if (node.tagName === 'BUTTON' && typeof node.click === 'function') { node.click(); return { clicked: true, text, via: 'click' }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`
const click = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
await sleep(6000)
const info = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  text: document.body.innerText.slice(-1800),
  buttons: Array.from(document.querySelectorAll('button,a,span')).map(e => String(e.textContent || '').trim()).filter(t => /创建|新建|保存|下一步|活动|折扣/.test(t) && t.length < 30).slice(0, 60)
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ click: click.result?.result?.value, page: info.result?.result?.value, requests }, null, 2).slice(0, 18000))
ws.close()
