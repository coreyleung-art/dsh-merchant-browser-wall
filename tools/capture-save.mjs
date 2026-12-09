const port = process.argv[2] || '59376'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) {
  console.log(JSON.stringify({ error: 'no page' }, null, 2))
  process.exit(0)
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const captured = []
ws.onmessage = event => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    pending.get(message.id)(message)
    pending.delete(message.id)
    return
  }
  if (message.method === 'Network.requestWillBeSent') {
    const request = message.params?.request || {}
    if (String(request.url || '').includes('uniSaveOrUpdate')) {
      captured.push({ url: request.url, method: request.method, postData: request.postData || '', headers: request.headers || {} })
    }
  }
}
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => {
  const next = ++id
  pending.set(next, resolve)
  ws.send(JSON.stringify({ id: next, method, params }))
})
await send('Network.enable')
const click = await (async () => {
  const expression = `(() => {
    const docs = [document]
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {}
    }
    for (const doc of docs) {
      const buttons = Array.from(doc.querySelectorAll('button,[role="button"],a,div'))
        .filter(el => String(el.textContent || '').trim() === '保存商品')
      if (buttons.length === 0) continue
      const button = buttons[0]
      const key = Object.keys(button).find(name => name.startsWith('__reactProps$'))
      const props = key ? button[key] : null
      if (props && typeof props.onClick === 'function') {
        props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button, nativeEvent: { type: 'click' } })
        return { clicked: true, method: 'react', key }
      }
      button.click()
      return { clicked: true, method: 'dom', key: key || '' }
    }
    return { clicked: false }
  })()`
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return result.result?.result?.value
})()
await new Promise(resolve => setTimeout(resolve, 10000))
const save = captured.find(item => item.postData.includes('uniProductVo')) || captured[0] || null
console.log(JSON.stringify({ click, captured: captured.map(item => ({ url: item.url, method: item.method, bodyLength: item.postData.length })), body: save ? save.postData.slice(0, 20000) : null }, null, 2))
ws.close()
