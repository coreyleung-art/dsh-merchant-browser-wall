import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const base = process.env.DSH_WEB_URL || process.env.MERCHANT_WALL_HOST || 'http://127.0.0.1:53604'
const edgeCandidates = [
  process.env.MERCHANT_WALL_EDGE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean)
const edge = edgeCandidates.find(candidate => fs.existsSync(candidate))
if (!edge) throw new Error('未找到 Edge/Chrome')
const port = 9334
const profile = path.join(os.tmpdir(), 'dsh-main-ui-probe')
fs.rmSync(profile, { recursive: true, force: true })
fs.mkdirSync(profile, { recursive: true })
const child = spawn(edge, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function connect(url) {
  const ws = new WebSocket(url)
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  let seq = 0
  const pending = new Map()
  ws.onmessage = event => {
    const message = JSON.parse(event.data)
    if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) }
  }
  const send = (method, params = {}) => new Promise(resolve => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
  return { ws, send }
}
try {
  let version = null
  for (let i = 0; i < 25; i += 1) {
    await sleep(400)
    try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); if (version.webSocketDebuggerUrl) break } catch {}
  }
  if (!version?.webSocketDebuggerUrl) throw new Error('Edge CDP 未就绪')
  const browser = await connect(version.webSocketDebuggerUrl)
  await browser.send('Target.createTarget', { url: base })
  await sleep(3500)
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const pageInfo = list.find(item => item.type === 'page' && item.url.startsWith(base)) || list.find(item => item.type === 'page')
  const page = await connect(pageInfo.webSocketDebuggerUrl)
  await page.send('Runtime.enable')
  const evalValue = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return result.result?.result?.value
  }
  const before = await evalValue(`({ url: location.href, title: document.title, text: String(document.body?.innerText || '').slice(0, 3000) })`)
  const shot = await page.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  if (shot.result?.data) fs.writeFileSync(process.argv[2] || 'main-ui-shot.png', Buffer.from(shot.result.data, 'base64'))
  console.log(JSON.stringify({ before, shot: Boolean(shot.result?.data) }, null, 2))
  page.ws.close()
  browser.ws.close()
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2))
} finally {
  try { child.kill() } catch {}
}
