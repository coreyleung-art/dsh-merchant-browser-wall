import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base'
const audit = JSON.parse(fs.readFileSync(path.join(root, 'audit.json'), 'utf8'))
const records = new Map()
for (const table of audit.tables) {
  const dir = path.join(root, 'records')
  const files = fs.readdirSync(dir).filter((name) => name.startsWith(table.id + '-') && name.endsWith('.ndjson')).sort()
  const rows = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) if (line.trim()) { try { rows.push(JSON.parse(line)) } catch {} }
  }
  records.set(table.name, rows)
}

function group(rows, field) {
  const out = {}
  for (const row of rows) {
    const value = Array.isArray(row[field]) ? row[field].join('/') : (row[field] ?? '(空)')
    out[value] = (out[value] || 0) + 1
  }
  return out
}

function compact(value, max = 220) {
  return String(typeof value === 'string' ? value : JSON.stringify(value ?? '')).slice(0, max)
}

const summary = {
  totalTables: audit.tables.length,
  totalRows: audit.tables.reduce((sum, table) => sum + table.rows, 0),
  emptyTables: audit.tables.filter((table) => table.rows === 0).map((table) => table.name),
  actionPrimitives: {
    total: (records.get('MCP 动作原语库') || []).length,
    risk: group(records.get('MCP 动作原语库') || [], '风险级'),
    platform: group(records.get('MCP 动作原语库') || [], '平台'),
    writeNames: (records.get('MCP 动作原语库') || []).filter((row) => ['高', '低'].includes((row['风险级'] || [])[0])).map((row) => row['名称']),
  },
  capabilities: {
    total: (records.get('能力清单') || []).length,
    status: group(records.get('能力清单') || [], '状态'),
    layer: group(records.get('能力清单') || [], '层级'),
    type: group(records.get('能力清单') || [], '类型'),
  },
  structures: {
    total: (records.get('结构变更登记') || []).length,
    action: group(records.get('结构变更登记') || [], '动作类型'),
    status: group(records.get('结构变更登记') || [], '状态'),
    channel: group(records.get('结构变更登记') || [], '通道'),
    recent: (records.get('结构变更登记') || []).slice(-8).map((row) => ({ id: row['变更单号'], action: row['动作类型'], status: row['状态'], content: compact(row['变更内容'], 120) })),
  },
  drift: (records.get('漂移监控') || []).map((row) => ({ id: row['漂移单号'], type: row['类型'], status: row['状态'], description: row['描述'] })),
  gates: (records.get('工程门') || []).map((row) => ({ name: row['门名'], plugin: row['插件'], status: row['状态'] })),
  rules: {
    total: (records.get('规则手册') || []).length,
    layer: group(records.get('规则手册') || [], '层级'),
    status: group(records.get('规则手册') || [], '状态'),
    names: (records.get('规则手册') || []).map((row) => row['规则编号'] + ' ' + row['名称']),
  },
  errors: {
    total: (records.get('错题本') || []).length,
    type: group(records.get('错题本') || [], '错题类型'),
    mechanism: group(records.get('错题本') || [], '错误机制'),
    sediment: group(records.get('错题本') || [], '是否已沉淀'),
  },
  blindSpots: {
    total: (records.get('盲区登记') || []).length,
    type: group(records.get('盲区登记') || [], '盲区类型'),
    status: group(records.get('盲区登记') || [], '状态'),
  },
  diagnosis: {
    nodes: (records.get('诊断节点') || []).length,
    symptoms: (records.get('症状索引') || []).length,
    scenarios: (records.get('经营场景') || []).length,
    rhythm: (records.get('日常节奏') || []).length,
    sop: (records.get('工作流SOP') || []).length,
  },
  inspection: {
    tasks: (records.get('巡检任务') || []).length,
    results: (records.get('巡检结果') || []).length,
    fourState: group(records.get('巡检结果') || [], '四态'),
    dualRows: (records.get('巡检结果-双兜底') || []).length,
    dualVerdict: group(records.get('巡检结果-双兜底') || [], '裁决'),
  },
  category: {
    structureRows: (records.get('商品分类结构') || []).length,
    assignmentRows: (records.get('商品分类归属') || []).length,
    uncategorizedSuggestions: (records.get('未分类建议') || []).length,
    structureTypes: group(records.get('商品分类结构') || [], '类型'),
  },
  volumes: {
    products: (records.get('全量商品主表') || []).length,
    productDaily: (records.get('商品日销汇总') || []).length,
    orderDaily: (records.get('订单日汇总') || []).length,
    orderDetail: (records.get('订单明细-2026Q4') || []).length,
  },
}
fs.writeFileSync(path.join(root, 'analysis-summary.json'), JSON.stringify(summary, null, 2), 'utf8')
console.log(JSON.stringify(summary, null, 2).slice(0, 20000))
