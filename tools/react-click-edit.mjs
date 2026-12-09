const port = process.argv[2] || '59376'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) {
  console.log(JSON.stringify({ error: 'no page', targets: list.map(item => ({ type: item.type, url: item.url })) }, null, 2))
  process.exit(0)
}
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
const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return result.result?.result?.value
}
await send('Page.navigate', { url: 'https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list' })
await new Promise(resolve => setTimeout(resolve, 6000))
await evaluate(`(() => {
  const nodes = Array.from(document.querySelectorAll('*')).filter(el => el.children.length === 0)
  const target = nodes.find(el => String(el.textContent || '').trim() === '商品列表')
  if (target) target.click()
  return true
})()`)
await new Promise(resolve => setTimeout(resolve, 5000))
let clicked = null
for (let attempt = 0; attempt < 12; attempt += 1) {
  clicked = await evaluate(`(() => {
    const frames = Array.from(document.querySelectorAll('iframe'))
    for (const frame of frames) {
      let doc = null
      try { doc = frame.contentDocument } catch {}
      if (!doc) continue
      const buttons = Array.from(doc.querySelectorAll('button')).filter(btn => String(btn.textContent || '').trim() === '编辑')
      if (buttons.length === 0) continue
      const button = buttons[0]
      const key = Object.keys(button).find(name => name.startsWith('__reactProps$'))
      const props = key ? button[key] : null
      if (props && typeof props.onClick === 'function') {
        props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: button, target: button, nativeEvent: { type: 'click' } })
        return { clicked: true, method: 'react', key, frameSrc: frame.src }
      }
      button.click()
      return { clicked: true, method: 'dom', key: key || '', frameSrc: frame.src }
    }
    return { clicked: false }
  })()`)
  if (clicked?.clicked) break
  await new Promise(resolve => setTimeout(resolve, 1000))
}
await new Promise(resolve => setTimeout(resolve, 6000))
const info = await evaluate(`(() => ({
  url: location.href,
  title: document.title,
  text: String(document.body?.innerText || '').slice(0, 2000),
  iframes: Array.from(document.querySelectorAll('iframe')).map(frame => {
    let doc = null
    try { doc = frame.contentDocument } catch {}
    return { src: frame.src, text: doc ? String(doc.body?.innerText || '').slice(0, 1500) : '' }
  })
}))()`)
const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter(item => item.type === 'page').map(item => ({ title: item.title, url: item.url }))
console.log(JSON.stringify({ clicked, info, targets }, null, 2))
ws.close()
