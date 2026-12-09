const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && !item.url.includes('/imworkbench/'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const captured = []
ws.onmessage = async event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Fetch.requestPaused') {
    const requestId = m.params.requestId
    const req = m.params.request || {}
    const method = String(req.method || 'GET').toUpperCase()
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method) && /activity|discount|promotion/i.test(String(req.url || ''))) {
      captured.push({ method, url: req.url, postData: String(req.postData || '').slice(0, 4000) })
      await send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
    } else {
      await send('Fetch.continueRequest', { requestId })
    }
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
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
await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
const clickOffline = await click('下线')
await sleep(2500)
const modal = await send('Runtime.evaluate', { expression: '({text:document.body.innerText.slice(-900)})', returnByValue: true })
const clickedConfirm = await click('确 定')
if (!clickedConfirm.result?.result?.value) await click('确认下线')
if (!clickedConfirm.result?.result?.value) await click('确定')
await sleep(4000)
console.log(JSON.stringify({ clickOffline: clickOffline.result?.result?.value, modal: modal.result?.result?.value, clickedConfirm: clickedConfirm.result?.result?.value, captured }, null, 2).slice(0, 16000))
ws.close()
