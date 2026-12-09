const port = process.argv[2] || '57379'
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = targets.find(item => item.type === 'page' && item.url.includes('/marketing/shangou/activity'))
if (!page) throw new Error('no marketing page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(async () => {
  const res = await fetch('/sg/business/item/activity/query/pageList?yodaReady=h5&csecplatform=4&csecversion=4.3.0', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
    body: JSON.stringify({ actType: 17, page: { pageNo: 1, pageSize: 100 }, queryReq: { source: [-1], actStatus: 101 }, alonePoi: true, loginPoiId: '31891737' })
  });
  const json = await res.json();
  const page = json?.data?.respPage || {};
  const list = page.pageContent || page.list || page.records || page.pageList || [];
  return { code: json?.code, message: json?.message, dataKeys: Object.keys(json?.data || {}), pageKeys: Object.keys(page), count: list.length, first: list[0] };
})()`
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 12000))
ws.close()
