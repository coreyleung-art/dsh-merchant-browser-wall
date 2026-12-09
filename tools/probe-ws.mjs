const base = process.env.DSH_WEB_URL || 'http://127.0.0.1:57350'
const url = base.replace(/^http/, 'ws') + '/merchant-wall/ws'
const ws = new WebSocket(url)
const messages = []
let frames = 0
ws.binaryType = 'arraybuffer'
ws.onopen = () => {
  ws.send(JSON.stringify({ op: 'attach' }))
}
ws.onmessage = event => {
  if (typeof event.data === 'string') {
    messages.push(event.data.slice(0, 500))
  } else {
    frames += 1
  }
}
setTimeout(() => {
  console.log(JSON.stringify({ url, state: ws.readyState, frames, messages }, null, 2))
  try { ws.close() } catch {}
  process.exit(0)
}, 6000)
