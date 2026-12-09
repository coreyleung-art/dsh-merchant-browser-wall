import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
const base = process.env.DSH_WEB_URL
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(file => fs.existsSync(file))
const port = 9446
const profile = path.join(os.tmpdir(), `dsh-passport-${process.pid}-${Date.now()}`)
fs.mkdirSync(profile, { recursive: true })
const child = spawn(edge, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, '--no-first-run', '--disable-gpu', 'about:blank'], { stdio: 'ignore' })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let browser = null
try {
  let version = null
  for (let i = 0; i < 30; i += 1) { await sleep(400); try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); if (version.webSocketDebuggerUrl) break } catch {} }
  const conn = async url => { const ws = new WebSocket(url); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject }); let seq = 0; const pending = new Map(); ws.onmessage = event => { const m = JSON.parse(event.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }; return { ws, send: (method, params = {}) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) }) } }
  browser = await conn(version.webSocketDebuggerUrl)
  await browser.send('Target.createTarget', { url: base + '/merchant-wall/api/bridge-ui' })
  await sleep(2500)
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const target = list.find(item => item.type === 'page' && item.url.includes('bridge-ui'))
  const page = await conn(target.webSocketDebuggerUrl)
  await sleep(3500)
  const result = await page.send('Runtime.evaluate', { returnByValue: true, timeout: 30000, expression: `(() => ({ summary: document.getElementById('passportSummary').textContent, rows: document.querySelectorAll('#passportBody tr').length, first: document.querySelector('#passportBody tr')?.innerText || '' }))()` })
  console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
  page.ws.close()
} finally { try { browser?.ws.close() } catch {}; try { child.kill() } catch {} }
