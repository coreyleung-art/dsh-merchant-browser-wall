import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base'
const audit = JSON.parse(fs.readFileSync(path.join(root, 'audit.json'), 'utf8'))
const tables = new Map()
const fieldsByTable = new Map()
const recordsByTable = new Map()

for (const table of audit.tables) {
  const fieldJson = JSON.parse(fs.readFileSync(path.join(root, 'fields', table.id + '.json'), 'utf8').replace(/^\uFEFF/, ''))
  const fields = fieldJson?.data?.fields || []
  fieldsByTable.set(table.id, fields)
  const rows = []
  const dir = path.join(root, 'records')
  for (const file of fs.readdirSync(dir).filter((name) => name.startsWith(table.id + '-') && name.endsWith('.ndjson')).sort()) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) if (line.trim()) rows.push(JSON.parse(line))
  }
  recordsByTable.set(table.id, rows)
  tables.set(table.id, table)
}

const idsByTable = new Map()
for (const [id, rows] of recordsByTable) idsByTable.set(id, new Set(rows.map((row) => row.record_id)))

const linkIssues = []
for (const [tableId, fields] of fieldsByTable) {
  for (const field of fields) {
    if (field.type !== 'link' || !field.link_table) continue
    const targetIds = idsByTable.get(field.link_table) || new Set()
    let total = 0
    let missing = 0
    for (const row of recordsByTable.get(tableId) || []) {
      const value = row[field.name]
      if (!Array.isArray(value)) continue
      for (const ref of value) {
        const id = typeof ref === 'string' ? ref : ref?.id
        if (!id) continue
        total += 1
        if (!targetIds.has(id)) missing += 1
      }
    }
    if (missing > 0) linkIssues.push({ table: tables.get(tableId)?.name || tableId, field: field.name, targetTable: field.link_table, total, missing })
  }
}

function duplicates(tableId, keyFields) {
  const rows = recordsByTable.get(tableId) || []
  const seen = new Map()
  for (const row of rows) {
    const key = keyFields.map((field) => JSON.stringify(row[field] ?? '')).join('|')
    seen.set(key, (seen.get(key) || 0) + 1)
  }
  return [...seen.entries()].filter(([, count]) => count > 1).slice(0, 10)
}

const primitiveRows = recordsByTable.get('tblavylPPLnrTrQv') || []
const primitiveIds = primitiveRows.map((row) => String(row['文本'] || row['名称'] || '').trim())
const duplicatePrimitiveIds = [...new Set(primitiveIds.filter((id, index) => id !== '' && primitiveIds.indexOf(id) !== index))]
const blankPrimitive = primitiveRows.filter((row) => !String(row['文本'] || row['名称'] || '').trim()).length
const missingPlatform = primitiveRows.filter((row) => !Array.isArray(row['平台']) || row['平台'].length === 0).length
const missingRisk = primitiveRows.filter((row) => !Array.isArray(row['风险级']) || row['风险级'].length === 0).length

const placeholderRows = []
for (const [tableId, rows] of recordsByTable) {
  const tableName = tables.get(tableId)?.name || tableId
  for (const row of rows) {
    const values = Object.entries(row).filter(([key]) => key !== 'record_id')
    const text = values.map(([, value]) => String(value ?? '')).join(' ')
    if (/(^|\s)(x|p|t|test|测试)(\s|$)/i.test(text) && text.length < 80) {
      placeholderRows.push({ table: tableName, recordId: row.record_id, text: text.slice(0, 120) })
    }
  }
}

const claims = []
for (const [tableId, rows] of recordsByTable) {
  for (const row of rows) {
    const text = Object.values(row).map((value) => String(value ?? '')).join(' ')
    for (const pattern of [/72条/, /3106/, /3105/, /30张表/, /144行/, /24分类/, /6店/]) {
      if (pattern.test(text)) claims.push({ table: tables.get(tableId)?.name || tableId, recordId: row.record_id, claim: text.match(pattern)?.[0] })
    }
  }
}

const findings = {
  tables: audit.tables.length,
  rows: audit.tables.reduce((sum, table) => sum + table.rows, 0),
  emptyTables: audit.tables.filter((table) => table.rows === 0).map((table) => table.name),
  primitive: { total: primitiveRows.length, blankPrimitive, missingPlatform, missingRisk, duplicatePrimitiveIds },
  linkIssues,
  duplicates: {
    actionPrimitives: duplicates('tblavylPPLnrTrQv', ['文本']),
    capabilities: duplicates('tblpVLOwjC7LLS79', ['能力名']),
    changes: duplicates('tbl76mZmbo3D1OYX', ['变更单号']),
    products: duplicates('tbl8OFpH1oINjG8z', ['spuId', '门店ID']),
    tagStructure: duplicates('tbl6kB6qTfxAZCzR', ['分类ID', '门店ID']),
  },
  placeholderRows,
  claims: claims.slice(0, 30),
}

const lines = ['# Base 数据可信度校验', '', `> 52 张表、26,719 行静态校验。不是“Base 说什么就信什么”。`, '']
lines.push('## 汇总', '')
lines.push('```text')
lines.push(`表: ${findings.tables}`)
lines.push(`行: ${findings.rows}`)
lines.push(`空表: ${findings.emptyTables.join('、') || '无'}`)
lines.push(`原语: ${primitiveRows.length}`)
lines.push(`原语缺平台: ${missingPlatform}`)
lines.push(`原语缺风险: ${missingRisk}`)
lines.push(`原语重复 ID: ${duplicatePrimitiveIds.length}`)
lines.push(`关联断链: ${linkIssues.length} 处字段`)
lines.push(`占位/测试行: ${placeholderRows.length}`)
lines.push('```')
lines.push('', '## 关联断链', '')
if (linkIssues.length === 0) lines.push('未发现。')
for (const issue of linkIssues) lines.push(`- ${issue.table} / ${issue.field} → ${issue.targetTable}：${issue.missing}/${issue.total} 断链`)
lines.push('', '## 重复键', '')
for (const [name, list] of Object.entries(findings.duplicates)) {
  lines.push(`### ${name}`, '')
  if (list.length === 0) lines.push('未发现。')
  for (const [key, count] of list) lines.push(`- ${key} × ${count}`)
  lines.push('')
}
lines.push('## 占位/测试行', '')
if (placeholderRows.length === 0) lines.push('未发现。')
for (const row of placeholderRows.slice(0, 20)) lines.push(`- ${row.table} ${row.recordId}: ${row.text}`)
lines.push('', '## 计数声明冲突线索', '')
for (const claim of claims) lines.push(`- ${claim.table} ${claim.recordId}: ${claim.claim}`)
fs.writeFileSync('merchant-browser-wall/docs/BASE-TRUST-AUDIT.md', lines.join('\n'), 'utf8')
fs.writeFileSync(path.join(root, 'trust-audit.json'), JSON.stringify(findings, null, 2), 'utf8')
console.log(JSON.stringify({ tables: findings.tables, rows: findings.rows, linkIssueFields: linkIssues.length, placeholderRows: placeholderRows.length, duplicatePrimitiveIds: duplicatePrimitiveIds.length, missingPlatform, missingRisk }))
