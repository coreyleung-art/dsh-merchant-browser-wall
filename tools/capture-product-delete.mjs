const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pageInfo = list.find(item => item.type === 'page' && item.url.includes('/reuse/sc/product/page/list/product/list'))
if (!pageInfo) throw new Error('no product list page')
const ws = new WebSocket(pageInfo.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const captured = []
ws.onmessage = async event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Fetch.requestPaused') {
    const req = m.params.request || {}
    if (String(req.method || 'GET') !== 'GET') {
      let postData = String(req.postData || '')
      if (!postData) {
        try { const r = await send('Fetch.getRequestPostData', { requestId: m.params.requestId }); postData = String(r.result?.postData || '') } catch {}
      }
      captured.push({ method: req.method, url: req.url, postData: postData.slice(0, 6000) })
      await send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Aborted' }).catch(() => {})
    } else {
      await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {})
    }
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] })
await sleep(500)
const clickDelete = await send('Runtime.evaluate', { expression: `(() => {
  const candidates = Array.from(document.querySelectorAll('button,span,div,a')).filter(el => {
    const t = String(el.textContent || '').trim();
    const r = el.getBoundingClientRect();
    return t === '删除' && r.width > 0 && r.height > 0;
  });
  for (const el of candidates) {
    let node = el;
    while (node) {
      const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
      if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, via: 'react', count: candidates.length }; }
      if (node.tagName === 'BUTTON') { node.click(); return { clicked: true, via: 'click', count: candidates.length }; }
      node = node.parentElement;
    }
  }
  return { clicked: false, count: candidates.length };
})()`, returnByValue: true, timeout: 30000 })
await sleep(1500)
const clickConfirm = await send('Runtime.evaluate', { expression: `(() => {
  for (const text of ['确认删除', '确定删除', '确定', '确认']) {
    const els = Array.from(document.querySelectorAll('button,span,div')).filter(el => { const t = String(el.textContent || '').trim(); const r = el.getBoundingClientRect(); return t === text && r.width > 0 && r.height > 0; });
    for (const el of els) {
      let node = el;
      while (node) {
        const key = Object.keys(node).find(k => k.startsWith('__reactProps'));
        if (key && node[key] && typeof node[key].onClick === 'function') { node[key].onClick({ preventDefault(){}, stopPropagation(){}, nativeEvent: {}, currentTarget: node, target: node }); return { clicked: true, text, via: 'react' }; }
        if (node.tagName === 'BUTTON') { node.click(); return { clicked: true, text, via: 'click' }; }
        node = node.parentElement;
      }
    }
  }
  return { clicked: false };
})()`, returnByValue: true, timeout: 30000 })
await sleep(4000)
await send('Fetch.disable').catch(() => {})
console.log(JSON.stringify({ clickDelete: clickDelete.result?.result?.value, clickConfirm: clickConfirm.result?.result?.value, captured }, null, 2).slice(0, 12000))
ws.close()
