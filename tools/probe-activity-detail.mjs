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
    if (/activity|discount|promotion|marketing/i.test(String(req.url || ''))) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 2000) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Network.enable')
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
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react' }; }
      if (node.tagName === 'A' || node.tagName === 'BUTTON') { node.click(); return { clicked: true, via: 'click' }; }
      node = node.parentElement;
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
const first = await click('营销活动')
await sleep(2500)
const child = await click('我的活动')
await sleep(9000)
const info = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  text: document.body.innerText.slice(-2200),
  iframes: Array.from(document.querySelectorAll('iframe')).map(f => f.src),
  links: Array.from(document.querySelectorAll('a')).map(a => ({ text: String(a.textContent || '').trim(), href: a.href })).filter(item => /活动|折扣|营销/.test(item.text)).slice(0, 30)
}))()`, returnByValue: true })
console.log(JSON.stringify({ first: first.result?.result?.value, child: child.result?.result?.value, page: info.result?.result?.value, requests: requests.slice(-30) }, null, 2).slice(0, 16000))
ws.close()
