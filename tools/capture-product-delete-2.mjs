const port = process.argv[2]
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url.includes('/reuse/sc/product/page/list'))
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const captured = []
ws.onmessage = async event => {
  const m = JSON.parse(event.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  if (m.method === 'Fetch.requestPaused') {
    const req = m.params.request || {}
    const nonGet = String(req.method || 'GET') !== 'GET'
    if (nonGet) {
      let postData = String(req.postData || '')
      if (!postData) { try { const r = await send('Fetch.getRequestPostData', { requestId: m.params.requestId }); postData = String(r.result?.postData || '') } catch {} }
      captured.push({ method: req.method, url: req.url, postData: postData.slice(0, 5000) })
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
const click = await send('Runtime.evaluate', { expression: `(() => {
  const btn = document.querySelector('button.src-components-EditForm-PoiDeleteBtn-index_actionButton');
  if (!btn) return { clicked: false, count: 0 };
  btn.click();
  return { clicked: true, count: document.querySelectorAll('button.src-components-EditForm-PoiDeleteBtn-index_actionButton').length };
})()`, returnByValue: true })
await sleep(2000)
const after = await send('Runtime.evaluate', { expression: `(() => ({
  text: document.body.innerText.slice(-1200),
  buttons: Array.from(document.querySelectorAll('button')).filter(el => { const t = String(el.textContent || '').trim(); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && /确认|确定|删除|取消/.test(t); }).map(el => ({ text: String(el.textContent || '').trim(), cls: String(el.className || '') }))
}))()`, returnByValue: true })
const confirm = await send('Runtime.evaluate', { expression: `(() => {
  const btn = Array.from(document.querySelectorAll('button')).find(el => { const t = String(el.textContent || '').trim(); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && /确认删除|确定删除|确认|确定/.test(t); });
  if (!btn) return { clicked: false };
  btn.click();
  return { clicked: true, text: String(btn.textContent || '').trim() };
})()`, returnByValue: true })
await sleep(3500)
await send('Fetch.disable').catch(() => {})
console.log(JSON.stringify({ click: click.result?.result?.value, after: after.result?.result?.value, confirm: confirm.result?.result?.value, captured }, null, 2).slice(0, 12000))
ws.close()
