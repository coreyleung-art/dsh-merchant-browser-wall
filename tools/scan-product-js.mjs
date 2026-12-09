const port = process.argv[2] || '49900'
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find(item => item.type === 'page' && item.url === 'https://shangoue.meituan.com/') || list.find(item => item.type === 'page' && item.url.startsWith('https://shangoue.meituan.com/'))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = event => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
await new Promise(resolve => { ws.onopen = resolve })
const send = (method, params = {}) => new Promise(resolve => { const next = ++id; pending.set(next, resolve); ws.send(JSON.stringify({ id: next, method, params })) })
const expression = `(() => {
  const out = new Set();
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    let win = null; try { win = frame.contentWindow } catch {}
    if (!win || !win.performance) continue;
    for (const entry of win.performance.getEntriesByType('resource')) {
      if (/\\.js(\\?|$)/.test(entry.name)) out.add(entry.name);
    }
  }
  return Array.from(out);
})()`
const result = await send('Runtime.evaluate', { expression, returnByValue: true, timeout: 30000 })
const urls = result.result?.result?.value || []
const paths = new Map()
const keywords = ['uniDelete', 'deleteProduct', 'productDelete', 'activityCreate', 'activityEdit', 'discount']
for (const url of urls) {
  try {
    const text = await (await fetch(url)).text()
    for (const match of text.matchAll(/\/reuse\/sc\/product[^"'`\\\s)]+/g)) {
      const path = match[0]
      if (path.length < 200) paths.set(path, url)
    }
    for (const keyword of keywords) {
      if (text.includes(keyword)) paths.set('KEYWORD:' + keyword, url)
    }
  } catch {}
}
console.log(JSON.stringify({ scanned: urls.length, paths: Array.from(paths.entries()).map(([path, source]) => ({ path: path.slice(0, 180), source })).slice(0, 300) }, null, 2))
ws.close()
