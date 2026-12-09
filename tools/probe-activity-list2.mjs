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
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && /activity|discount|promotion/i.test(String(req.url || ''))) requests.push({ method: req.method, url: req.url, postData: String(req.postData || '').slice(0, 1200) })
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
await send('Network.enable')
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
})()`, returnByValue: true, timeout: 30000 })
await send('Page.navigate', { url: 'https://shangoue.meituan.com/marketing/shangou/activity/pc/merchant/myActivity' })
await new Promise(resolve => setTimeout(resolve, 10000))
const clickManage = await click('活动管理')
await new Promise(resolve => setTimeout(resolve, 8000))
const info = await send('Runtime.evaluate', { expression: `(() => ({
  url: location.href,
  text: document.body.innerText.slice(-3500),
  buttons: Array.from(document.querySelectorAll('button,span,div,a')).filter(el => { const t = String(el.textContent || '').trim(); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && t.length < 14 && /编辑|详情|活动管理|进行中|结束|删除|复制/.test(t); }).slice(0, 60).map(el => ({ tag: el.tagName, text: String(el.textContent || '').trim(), cls: String(el.className || '') }))
}))()`, returnByValue: true })
console.log(JSON.stringify({ clickManage: clickManage.result?.result?.value, page: info.result?.result?.value, requests: requests.slice(-40) }, null, 2).slice(0, 16000))
ws.close()
