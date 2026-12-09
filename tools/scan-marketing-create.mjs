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
const result = await send('Runtime.evaluate', { expression: `(() => performance.getEntriesByType('resource').map(e => e.name).filter(name => /\\.js(\\?|$)/.test(name)))()`, returnByValue: true, timeout: 30000 })
const urls = result.result?.result?.value || []
const found = new Map()
for (const url of urls) {
  try {
    const text = await (await fetch(url)).text()
    for (const match of text.matchAll(/\/sg\/business\/[^"'`\\\s)]+/g)) {
      const path = match[0]
      if (/create|save|addActivity|newActivity|submit/i.test(path)) found.set(path, url)
    }
  } catch {}
}
console.log(JSON.stringify({ jsCount: urls.length, paths: Array.from(found.entries()).map(([path, source]) => ({ path: path.slice(0, 220), source: source.split('/').pop() })).slice(0, 200) }, null, 2))
ws.close()
