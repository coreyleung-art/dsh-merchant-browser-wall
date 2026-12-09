#!/usr/bin/env node
/**
 * import-primitives.mjs — 离线把 mtm 动作原语目录规范化为「只读原语 → 配方种子」目录。
 *
 * 只读、离线、不执行原语：
 *   node tools/import-primitives.mjs --source <meituan-multi 仓库目录> [--commit <sha>] [--out recipes]
 *
 * 输出：
 *   recipes/primitives.read.json  （只含 risk=read 的原语，带来源/就绪度/缺口）
 *   recipes/primitives.read.md    （人读清单）
 *
 * 设计原则：
 * - 只吸收 read 原语；low/high 写动作只计数、不写入目录（未来 action-catalog 单独做）。
 * - 不生成可执行配方，只生成「候选种子」；字段路径/等待条件/正反例仍需真实店 sniff + 验收。
 * - 不复制业务数据/示例账号；只保留入口、参数、验证摘要与来源。
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      out[key] = next
      i++
    } else {
      out[key] = true
    }
  }
  return out
}

function scriptOf(row) {
  const raw = row && row.script
  if (!raw) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  return raw
}

function classify(script) {
  if (script.api && (script.method || script.body)) return 'platform-api'
  if (script.nav || script.steps || script.special) return 'page'
  if (script.module) return 'module'
  if (script.entry || script.ui || script.data) return 'ui-note'
  if (script.engine || script.action || script.status) return 'engine'
  return 'unknown'
}

function readinessOf(kind, script) {
  if (kind === 'platform-api' && typeof script.api === 'string' && script.api !== '') return 'direct-api'
  const hasEntry = Boolean(script.entry) || Boolean(script.ui) || (Array.isArray(script.nav) && script.nav.length > 0)
  if (kind === 'page' || kind === 'ui-note') return hasEntry ? 'needs-sniff' : 'needs-entry'
  if (kind === 'module') return 'needs-module-port'
  return 'not-a-recipe'
}

function countCases(cases) {
  if (!cases || typeof cases !== 'object') return { positive: 0, reverse: 0 }
  return {
    positive: Array.isArray(cases.positive) ? cases.positive.length : 0,
    reverse: Array.isArray(cases.reverse) ? cases.reverse.length : 0,
  }
}

function normalizeParams(params) {
  if (!params || typeof params !== 'object') return {}
  return JSON.parse(JSON.stringify(params))
}

function scanModuleHints(sourceDir, modulePath) {
  const hints = { endpoints: [], apiPaths: [], selectors: [], pagination: [], moduleFile: '', bytes: 0 }
  if (!sourceDir || !modulePath || typeof modulePath !== 'string') return hints
  const root = path.resolve(sourceDir)
  const file = path.resolve(root, modulePath)
  if (!file.startsWith(root + path.sep)) return hints
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return hints
  const stat = fs.statSync(file)
  if (stat.size > 400_000) return hints
  const text = fs.readFileSync(file, 'utf8')
  hints.moduleFile = modulePath
  hints.bytes = stat.size
  const endpoints = new Set()
  for (const match of text.matchAll(/https?:\/\/[^\s"'`<>)]+/g)) {
    try {
      const url = new URL(match[0])
      if (!/(meituan\.com|ele\.me|dianping\.com|sankuai\.com)$/i.test(url.hostname)) continue
      endpoints.add(url.origin + url.pathname)
    } catch {}
    if (endpoints.size >= 12) break
  }
  hints.endpoints = [...endpoints]
  const paths = new Set()
  for (const match of text.matchAll(/["'`](\/(?:api|reuse|gw|sc|retail|v\d+)[A-Za-z0-9_/.:-]{2,})["'`]/g)) {
    const value = match[1]
    if (/token|secret|cookie|sign/i.test(value)) continue
    paths.add(value)
    if (paths.size >= 15) break
  }
  hints.apiPaths = [...paths]
  const selectors = new Set()
  for (const match of text.matchAll(/\[[^\]]*(?:class|data-|role|aria-)[^\]]*\]/g)) {
    const value = match[0].slice(0, 120)
    if (value.length < 4) continue
    selectors.add(value)
    if (selectors.size >= 8) break
  }
  hints.selectors = [...selectors]
  for (const token of ['pageNum', 'pageSize', 'totalCount', 'maxPages', 'nextPage']) {
    if (text.includes(token)) hints.pagination.push(token)
  }
  return hints
}

function normalizePrimitive(row, sourceMeta, sourceDir) {
  const script = scriptOf(row)
  const kind = classify(script)
  const readiness = readinessOf(kind, script)
  const verify = script.verify && typeof script.verify === 'object' ? script.verify : {}
  const cases = countCases(row.verify_cases)
  const moduleHints = kind === 'module' ? scanModuleHints(sourceDir, script.module) : { endpoints: [], apiPaths: [], selectors: [], pagination: [], moduleFile: '', bytes: 0 }
  const entry = {
    url: typeof script.entry === 'string' && /^https?:\/\//i.test(script.entry) ? script.entry : '',
    menuPath: Array.isArray(script.nav) ? script.nav.filter(x => typeof x === 'string') : [],
    uiNote: typeof script.ui === 'string' ? script.ui : '',
    drawer: typeof script.drawer === 'string' ? script.drawer : '',
  }
  const api = {
    path: typeof script.api === 'string' ? script.api : '',
    method: typeof script.method === 'string' ? script.method : '',
    bodyTemplate: typeof script.body === 'string' ? script.body : '',
  }
  const gaps = []
  if (!entry.url) gaps.push('missing-entry-url')
  if (!entry.menuPath.length) gaps.push('missing-menu-path')
  if (kind === 'module') gaps.push('module-logic-not-extracted')
  if (kind === 'module' && moduleHints.moduleFile === '') gaps.push('module-file-missing')
  if (api.path === '') gaps.push('missing-api-path')
  if (cases.positive === 0) gaps.push('missing-positive-case')
  if (cases.reverse === 0) gaps.push('missing-reverse-case')
  return {
    id: row.intent_key,
    name: row.name || row.intent_key,
    platform: row.channel || 'any',
    risk: 'read',
    kind,
    readiness,
    entry,
    api,
    module: typeof script.module === 'string' ? script.module : '',
    fn: typeof script.fn === 'string' ? script.fn : '',
    engine: typeof script.engine === 'string' ? script.engine : '',
    action: typeof script.action === 'string' ? script.action : '',
    params: normalizeParams(row.params_schema),
    describes: typeof script.desc === 'string'
      ? script.desc
      : (typeof script.data === 'string' ? script.data : (typeof script.note === 'string' ? script.note : '')),
    moduleHints,
    verify: {
      selector: typeof verify.selector === 'string' ? verify.selector : '',
      expect: typeof verify.expect === 'string' ? verify.expect : '',
      positive: cases.positive,
      reverse: cases.reverse,
    },
    gaps,
    source: sourceMeta,
  }
}

export function buildCatalog(raw, meta = {}) {
  const rows = Array.isArray(raw) ? raw : (Array.isArray(raw?.primitives) ? raw.primitives : [])
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('contract/primitives.json 里没有 primitives')
  const source = {
    repo: meta.repo || 'unknown',
    commit: meta.commit || 'unknown',
    contractGeneratedAt: typeof raw?.generated_at === 'string' ? raw.generated_at : '',
    contractSource: typeof raw?.source === 'string' ? raw.source : '',
    sourceSha256: typeof raw?.source_sha256 === 'string' ? raw.source_sha256 : '',
  }
  const readRows = rows.filter(row => row && row.risk_level === 'read')
  const excluded = rows.filter(row => !row || row.risk_level !== 'read')
  const primitives = readRows.map(row => normalizePrimitive(row, source, meta.sourceDir))
  const byKind = {}
  const byReadiness = {}
  const byPlatform = {}
  for (const item of primitives) {
    byKind[item.kind] = (byKind[item.kind] || 0) + 1
    byReadiness[item.readiness] = (byReadiness[item.readiness] || 0) + 1
    byPlatform[item.platform] = (byPlatform[item.platform] || 0) + 1
  }
  if (primitives.some(item => item.risk !== 'read')) throw new Error('只读目录混入了非 read 原语')
  return {
    schemaVersion: 1,
    kind: 'dangban-read-primitive-catalog',
    generatedAt: new Date().toISOString(),
    source,
    counts: {
      total: rows.length,
      read: primitives.length,
      excludedWrite: excluded.length,
      byKind,
      byReadiness,
      byPlatform,
    },
    primitives,
  }
}

function toMarkdown(catalog) {
  const lines = [
    '# 只读原语 → 配方种子目录',
    '',
    `来源：${catalog.source.repo} · commit ${catalog.source.commit}`,
    `生成时间：${catalog.generatedAt}`,
    '',
    `共 ${catalog.counts.total} 条原语，只吸收 read ${catalog.counts.read} 条；排除写动作 ${catalog.counts.excludedWrite} 条。`,
    '',
    '| 就绪度 | 数量 |',
    '|---|---|',
  ]
  for (const [key, value] of Object.entries(catalog.counts.byReadiness)) lines.push(`| ${key} | ${value} |`)
  lines.push('', '| 原语 | 名称 | 平台 | 类型 | 就绪度 | 入口/接口 | 缺口 |', '|---|---|---|---|---|---|---|')
  for (const item of catalog.primitives) {
    const entry = item.entry.url || (item.entry.menuPath.length ? item.entry.menuPath.join(' > ') : (item.api.path || item.module || ''))
    const gaps = item.gaps.length ? item.gaps.join(', ') : '—'
    lines.push(`| \`${item.id}\` | ${item.name} | ${item.platform} | ${item.kind} | ${item.readiness} | ${entry || '—'} | ${gaps} |`)
  }
  lines.push('', '> 说明：本目录只生成候选，不自动上线；字段路径/等待条件/正反例必须用真实登录态 sniff 与验收后，才写入 platformRecipes。')
  return lines.join('\n') + '\n'
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const sourceDir = args.source && args.source !== true ? path.resolve(String(args.source)) : ''
  if (!sourceDir) {
    console.error('用法：node tools/import-primitives.mjs --source <meituan-multi 仓库目录> [--commit <sha>] [--out recipes]')
    process.exit(2)
  }
  const contractPath = path.join(sourceDir, 'contract', 'primitives.json')
  if (!fs.existsSync(contractPath)) {
    console.error('找不到 ' + contractPath)
    process.exit(2)
  }
  const raw = JSON.parse(fs.readFileSync(contractPath, 'utf8').replace(/^\uFEFF/, ''))
  const guessCommit = (path.basename(sourceDir).match(/-([0-9a-f]{40})$/) || [])[1] || ''
  const commit = typeof args.commit === 'string' ? args.commit : guessCommit
  const catalog = buildCatalog(raw, { repo: path.basename(sourceDir), commit, sourceDir })
  const outDir = path.resolve(typeof args.out === 'string' ? args.out : path.join(import.meta.dirname, '..', 'recipes'))
  fs.mkdirSync(outDir, { recursive: true })
  const jsonPath = path.join(outDir, 'primitives.read.json')
  const mdPath = path.join(outDir, 'primitives.read.md')
  fs.writeFileSync(jsonPath, JSON.stringify(catalog, null, 2) + '\n', 'utf8')
  fs.writeFileSync(mdPath, toMarkdown(catalog), 'utf8')
  console.log(JSON.stringify({ ok: true, jsonPath, mdPath, counts: catalog.counts }, null, 2))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error('import-primitives failed:', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
