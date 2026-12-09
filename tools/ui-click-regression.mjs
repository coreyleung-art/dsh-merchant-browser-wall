#!/usr/bin/env node
/**
 * 点击级回归：桥接工作台（无需 DSH 登录态）。
 * 使用 Edge headless + CDP 真实点击按钮，不依赖 Playwright。
 * 用法：node tools/ui-click-regression.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const base = process.env.DSH_WEB_URL || process.env.MERCHANT_WALL_HOST || ''
if (!base) throw new Error('缺少 DSH_WEB_URL / MERCHANT_WALL_HOST；请由 Host 注入当前地址')
const edgeCandidates = [
  process.env.MERCHANT_WALL_EDGE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
].filter(Boolean)
const edge = edgeCandidates.find(candidate => fs.existsSync(candidate))
if (!edge) throw new Error('未找到 Edge/Chrome；可设置 MERCHANT_WALL_EDGE 指向浏览器可执行文件')
const port = Number(process.env.MERCHANT_WALL_CDP_PORT) || 9333
const profile = path.join(os.tmpdir(), `dsh-ui-click-regression-${process.pid}-${Date.now()}`)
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

let browser = null
let page = null
try {
  let version = null
  for (let i = 0; i < 25; i += 1) {
    await sleep(400)
    try {
      version = await (await fetch('http://127.0.0.1:' + port + '/json/version')).json()
      if (version.webSocketDebuggerUrl) break
    } catch {}
  }
  if (!version?.webSocketDebuggerUrl) throw new Error('Edge CDP 未就绪')
  browser = await connect(version.webSocketDebuggerUrl)
  await browser.send('Target.createTarget', { url: base + '/merchant-wall/api/bridge-ui' })
  await sleep(1500)
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
  const pageInfo = list.find(item => item.type === 'page' && item.url.includes('bridge-ui')) || list.find(item => item.type === 'page')
  if (!pageInfo) throw new Error('没有找到 bridge-ui 页面')
  page = await connect(pageInfo.webSocketDebuggerUrl)
  await page.send('Runtime.enable')
  await sleep(2000)

  const result = await page.send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async function(){
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const text = () => document.body ? document.body.innerText : '';
      const click = label => {
        const el = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').trim() === label);
        if (!el) throw new Error('找不到按钮: ' + label);
        el.click();
        return true;
      };
      const checks = [];
      checks.push({ name: 'page_loaded', pass: text().includes('桥接工作台') });
      click('读取缓存');
      await sleep(3000);
      checks.push({ name: 'capability_click', pass: /能力\\s*\\d+/.test(text()) });
      click('重新读取');
      await sleep(1000);
      checks.push({ name: 'mapping_click', pass: text().includes('已读取') });
      const full = document.getElementById('costFull');
      if (full) full.checked = false;
      click('加载聚合');
      await sleep(20000);
      checks.push({ name: 'cost_click', pass: text().includes('门店利润') && text().includes('收入') });
      click('刷新任务');
      await sleep(1000);
      checks.push({ name: 'jobs_click', pass: text().includes('任务列表') });
      return { checks, text: text().slice(0, 400) };
    })()`,
  })
  const value = result.result?.result?.value || {}
  const checks = Array.isArray(value.checks) ? value.checks : []
  const passed = checks.length > 0 && checks.every(item => item.pass === true)
  console.log(JSON.stringify({ ok: passed, checks, preview: value.text || '' }, null, 2))
  process.exitCode = passed ? 0 : 1
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }, null, 2))
  process.exitCode = 1
} finally {
  try { page?.ws.close() } catch {}
  try { browser?.ws.close() } catch {}
  try { child.kill() } catch {}
}
