import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const base = process.env.DSH_WEB_URL
if (!base) throw new Error('missing DSH_WEB_URL')
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(file => fs.existsSync(file))
if (!edge) throw new Error('edge not found')
const port = 9444
const profile = path.join(os.tmpdir(), `dsh-discount-ui-${process.pid}-${Date.now()}`)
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
  await sleep(3000)
  const result = await page.send('Runtime.evaluate', { awaitPromise: true, returnByValue: true, timeout: 60000, expression: `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const setSelect = (id, value) => { const el = document.getElementById(id); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };
    const checks = [];
    checks.push({ name: 'store_rows', pass: document.querySelectorAll('#storeDiscountBody tr').length > 0 });
    checks.push({ name: 'effect_columns', pass: document.querySelectorAll('#storeDiscountView thead th').length === 12 });
    setSelect('discountSort', 'bestPrice'); await sleep(300);
    const prices = Array.from(document.querySelectorAll('#storeDiscountBody tr')).map(row => Number((row.querySelector('.price-expected')?.textContent || '').replace(/[^0-9.]/g, ''))).filter(Boolean);
    checks.push({ name: 'price_sort', pass: prices.length > 1 && prices.every((price, index) => index === 0 || prices[index - 1] <= price) });
    setSelect('filterBrand', '守白鲜花'); await sleep(300);
    const brandRows = Array.from(document.querySelectorAll('#storeDiscountBody tr'));
    checks.push({ name: 'brand_filter', pass: brandRows.length > 0 && brandRows.every(row => row.textContent.includes('守白鲜花')) });
    setSelect('filterBrand', ''); document.getElementById('crossOnly').checked = true; document.getElementById('crossOnly').dispatchEvent(new Event('change', { bubbles: true })); await sleep(300);
    document.getElementById('discountByProduct').click(); await sleep(300);
    const groups = Array.from(document.querySelectorAll('#productDiscountBody tr.group-row'));
    checks.push({ name: 'cross_only', pass: groups.length > 0 && groups.every(group => /\\d+ 个门店/.test(group.textContent) && !/1 个门店/.test(group.textContent)) });
    const history = document.querySelector('[data-history-store]');
    if (history) { history.click(); await sleep(400); checks.push({ name: 'history_dialog', pass: document.getElementById('historyDialog').open && document.getElementById('historyBody').textContent.includes('预计到手价趋势') }); }
    else checks.push({ name: 'history_dialog', pass: false });
    return { checks, groups: groups.length, rows: document.querySelectorAll('#storeDiscountBody tr').length };
  })()` })
  console.log(JSON.stringify(result.result?.result?.value || result, null, 2))
} finally {
  try { browser?.close() } catch {}
  try { child.kill() } catch {}
}
