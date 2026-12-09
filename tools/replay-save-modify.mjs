import fs from 'node:fs'

const port = process.argv[2] || '60685'
const input = process.argv[3] || 'capture-target-save.json'
const payload = JSON.parse(fs.readFileSync(input, 'utf8'))
const target = payload.uniProductVo
const color = (target.categoryAttr || []).find(attr => attr.name === '色系')
if (color) {
  color.productPropValues = [{ id: 1300000269, value: '粉色', sequence: 1, valueExtend: null }]
}
const payloadText = JSON.stringify(payload)
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => {
  const next = ++id
  pending.set(next, resolve)
  ws.send(JSON.stringify({ id: next, method, params }))
})
const expression = `(async () => {
  if (!window.H5guard || !window.H5guard.sign) return { stage: 'sign-missing' };
  const jsonStr = ${JSON.stringify(payloadText)};
  const preSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniPreValidate', data: jsonStr });
  const preRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniPreValidate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, preSign.headers || {}), body: jsonStr, credentials: 'include' });
  const pre = await preRes.json().catch(() => null);
  const saveSign = await window.H5guard.sign({ url: '/reuse/sc/product/uniapi/product/uniSaveOrUpdate', data: jsonStr });
  const saveRes = await fetch('https://shangoue.meituan.com/reuse/sc/product/uniapi/product/uniSaveOrUpdate?yodaReady=h5&csecplatform=4&csecversion=4.3.0', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, saveSign.headers || {}), body: jsonStr, credentials: 'include' });
  const save = await saveRes.json().catch(() => null);
  return { pre, save };
})()`
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: 60000 })
console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
ws.close()
