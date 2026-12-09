const port = process.argv[2] || '56983'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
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
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 1000) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const clickText = async texts => {
  const expression = `(() => {
    const texts = ${JSON.stringify(texts)};
    for (const el of Array.from(document.querySelectorAll('span,a,button,[role="button"]'))) {
      const text = String(el.textContent || '').trim();
      if (!texts.some(t => text === t || text.includes(t))) continue;
      let node = el;
      while (node && !node.onclick && !(node.tagName === 'BUTTON') && !(node.tagName === 'A')) {
        const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
        if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, text, via: 'react' }; }
        node = node.parentElement;
      }
      if (node && typeof node.click === 'function') { node.click(); return { clicked: true, text, via: 'click' }; }
    }
    return { clicked: false, texts };
  })()`
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
  return result.result?.result?.value
}
await send('Network.enable')
await clickText(['营销活动'])
await sleep(1500)
await clickText(['店铺活动'])
await sleep(5000)
const pageInfo = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  iframes: Array.from(document.querySelectorAll('iframe')).map(f => f.src),
  text: document.body.innerText.slice(0, 1500),
  buttons: Array.from(document.querySelectorAll('button,a,span')).map(e => String(e.textContent || '').trim()).filter(t => /创建|新建|活动|折扣/.test(t)).slice(0, 40)
}))()`, returnByValue: true, timeout: 30000 })
console.log(JSON.stringify({ page: pageInfo.result?.result?.value, requests }, null, 2).slice(0, 20000))
ws.close()
