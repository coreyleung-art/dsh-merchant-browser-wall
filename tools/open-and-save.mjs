import fs from 'node:fs'

const port = process.argv[2] || '59376'
const outFile = process.argv[3] || 'capture-save-body.json'
const productName = process.argv[4] || ''
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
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
    if (String(request.url || '').includes('uniSaveOrUpdate') && request.method === 'POST') {
      captured.push({ url: request.url, postData: request.postData || '', headers: request.headers || {} })
    }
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await send('Network.enable')
await send('Page.navigate', { url: 'https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list' })
await sleep(6000)
await evaluate(`(() => {
  const nodes = Array.from(document.querySelectorAll('*')).filter(el => el.children.length === 0)
  const target = nodes.find(el => String(el.textContent || '').trim() === '商品列表')
  if (target) target.click()
  return true
})()`)
await sleep(5000)

let edit = null
for (let attempt = 0; attempt < 12; attempt += 1) {
  edit = await evaluate(`(() => {
    const docs = [document]
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {}
    }
    for (const doc of docs) {
      let button = null
      if (${JSON.stringify(productName)} !== '') {
        const leaf = Array.from(doc.querySelectorAll('*')).find(el => el.children.length === 0 && String(el.textContent || '').includes(${JSON.stringify(productName)}))
        if (leaf) {
          let row = leaf
          for (let i = 0; i < 10 && row; i += 1) {
            button = Array.from(row.querySelectorAll('button,[role="button"],a')).find(el => String(el.textContent || '').trim() === '编辑')
            if (button) break
            row = row.parentElement
          }
        }
      }
      if (!button) button = Array.from(doc.querySelectorAll('button,[role="button"],a')).find(el => String(el.textContent || '').trim() === '编辑')
      if (!button) continue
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
  })()`)
  if (edit?.clicked) break
  await sleep(1000)
}
await sleep(6000)

let saveClick = null
for (let attempt = 0; attempt < 12; attempt += 1) {
  saveClick = await evaluate(`(() => {
    const docs = [document]
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try { if (frame.contentDocument) docs.push(frame.contentDocument) } catch {}
    }
    for (const doc of docs) {
      const button = Array.from(doc.querySelectorAll('button,[role="button"],a,div')).find(el => String(el.textContent || '').trim() === '保存商品')
      if (!button) continue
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
  })()`)
  if (saveClick?.clicked) break
  await sleep(1000)
}
await sleep(10000)

const body = captured.find(item => item.postData.includes('uniProductVo'))?.postData || captured[0]?.postData || null
if (body) fs.writeFileSync(outFile, body, 'utf8')
const info = await evaluate(`(() => ({ url: location.href, title: document.title, text: String(document.body?.innerText || '').slice(0, 1200) }))()`)
console.log(JSON.stringify({ edit, saveClick, captured: captured.map(item => ({ url: item.url, bodyLength: item.postData.length })), bodyFile: body ? outFile : null, info }, null, 2))
ws.close()
