import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const base = process.env.DSH_WEB_URL
if (!base) throw new Error('missing DSH_WEB_URL')
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(file => fs.existsSync(file))
if (!edge) throw new Error('edge not found')
const port = 9445
const profile = path.join(os.tmpdir(), `dsh-promotion-ui-${process.pid}-${Date.now()}`)
fs.mkdirSync(profile, { recursive: true })
const child = spawn(edge, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let seq = 0
  const pending = new Map()
  ws.onmessage = event => { const message = JSON.parse(event.data); if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) } }
  const send = (method, params = {}) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  return { send, close: () => ws.close() }
}
let browser = null
try {
  let version = null
  for (let i = 0; i < 30; i += 1) { await sleep(400); try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); if (version.webSocketDebuggerUrl) break } catch {} }
  if (!version?.webSocketDebuggerUrl) throw new Error('edge cdp not ready')
  browser = await connect(version.webSocketDebuggerUrl)
  await browser.send('Target.createTarget', { url: base + '/merchant-wall/api/bridge-ui' })
  await sleep(2500)
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const target = list.find(item => item.type === 'page' && item.url.includes('bridge-ui'))
  if (!target) throw new Error('bridge-ui not found')
  const page = await connect(target.webSocketDebuggerUrl)
  await page.send('Runtime.enable')
  await sleep(2500)
  const result = await page.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, timeout: 90000, expression: `(async () => {
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    document.getElementById('refreshPromotion').click();
    for (let i = 0; i < 80; i += 1) { await sleep(1000); if (!document.getElementById('refreshPromotion').disabled) break; }
    const rows = Array.from(document.querySelectorAll('#promotionBody tr')).map(row => row.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean);
    return { state: document.getElementById('promotionState').textContent, rows };
  })()` })
  console.log(JSON.stringify(result.result?.result?.value || result, null, 2).slice(0, 8000))
} finally {
  try { browser?.close() } catch {}
  try { child.kill() } catch {}
}
