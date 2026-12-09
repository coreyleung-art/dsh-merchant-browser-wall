import fs from 'node:fs'
import path from 'node:path'

const root = 'merchant-browser-wall/dev-artifacts/feishu-base'
const audit = JSON.parse(fs.readFileSync(path.join(root, 'audit.json'), 'utf8'))
const cross = JSON.parse(fs.readFileSync(path.join(root, 'crosscheck.json'), 'utf8'))
const summary = JSON.parse(fs.readFileSync(path.join(root, 'analysis-summary.json'), 'utf8'))
const snapshot = {
  source: 'feishu-base:QyJdbMK7PaL4O2sJIhpcgndQnEh',
  fetchedAt: '2026-11-08',
  tables: audit.tables.length,
  rows: audit.tables.reduce((sum, table) => sum + table.rows, 0),
  emptyTables: audit.tables.filter((table) => table.rows === 0).map((table) => table.name),
  products: cross.base.products,
  structureRows: cross.base.structureRows,
  latestProductDaily: cross.base.latestDaily,
  latestOrderDaily: cross.base.latestOrder,
  placeholders: 2,
  missingPrimitivePlatform: 9,
  missingPrimitiveRisk: 9,
  primitives: summary.actionPrimitives.total,
  capabilities: summary.capabilities.total,
  changes: summary.structures.total,
  drift: summary.drift.length,
  rules: summary.rules.total,
  gates: summary.gates.length,
  errors: summary.errors.total,
  blindSpots: summary.blindSpots.total,
}
fs.writeFileSync('merchant-browser-wall/adapters/base-snapshot.json', JSON.stringify(snapshot, null, 2), 'utf8')
console.log(JSON.stringify(snapshot))
