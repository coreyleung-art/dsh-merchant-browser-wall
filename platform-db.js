import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS platform_capture_run (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  store_id TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  endpoint TEXT NOT NULL DEFAULT '',
  captured_at INTEGER NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0,
  raw_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS platform_entity (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL,
  store_id TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  parent_id TEXT NOT NULL DEFAULT '',
  raw_json TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  hash TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  UNIQUE(platform, store_id, entity_type, platform_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_entity_type ON platform_entity(platform, store_id, entity_type);
CREATE TABLE IF NOT EXISTS platform_field (
  platform TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  path TEXT NOT NULL,
  value_type TEXT NOT NULL DEFAULT '',
  sample TEXT NOT NULL DEFAULT '',
  occurrences INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY(platform, entity_type, path)
);
CREATE TABLE IF NOT EXISTS platform_value (
  entity_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  path TEXT NOT NULL,
  value_json TEXT NOT NULL DEFAULT 'null',
  value_type TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(entity_id, path)
);
CREATE INDEX IF NOT EXISTS idx_platform_value_entity ON platform_value(entity_id);
CREATE INDEX IF NOT EXISTS idx_platform_value_path ON platform_value(entity_type, path);
CREATE TABLE IF NOT EXISTS platform_value_item (
  entity_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  path TEXT NOT NULL,
  array_index INTEGER NOT NULL DEFAULT -1,
  value_json TEXT NOT NULL DEFAULT 'null',
  value_type TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(entity_id, path, array_index)
);
CREATE INDEX IF NOT EXISTS idx_platform_value_item_entity ON platform_value_item(entity_id);
CREATE INDEX IF NOT EXISTS idx_platform_value_item_path ON platform_value_item(entity_type, path);
`

const typeOf = value => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return typeof value
}

const sampleOf = value => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.slice(0, 240)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return 'array[' + value.length + ']'
  return 'object'
}

function projectValue(raw, path) {
  if (!path) return null
  let current = raw
  for (const part of path.split('.')) {
    const key = part.replace(/\[\]$/, '')
    if (Array.isArray(current)) current = current[0]
    if (current === null || current === undefined || typeof current !== 'object') return null
    current = current[key]
  }
  if (current === null || current === undefined) return null
  if (typeof current === 'object') return JSON.stringify(current)
  return current
}

function walkFields(value, prefix, arrayIndex, out) {
  if (Array.isArray(value)) {
    const next = prefix + '[]'
    out.push({ path: next, arrayIndex: -1, type: 'array', sample: 'array[' + value.length + ']', value })
    for (let i = 0; i < value.length; i += 1) walkFields(value[i], next, i, out)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const next = prefix ? prefix + '.' + key : key
      if (Array.isArray(child)) out.push({ path: next, arrayIndex, type: 'array', sample: 'array[' + child.length + ']', value: child })
      walkFields(child, next, arrayIndex, out)
    }
    return
  }
  if (prefix) out.push({ path: prefix, arrayIndex, type: typeOf(value), sample: sampleOf(value), value })
}

const PROJECTIONS = {
  product_list_item: {
    id: 'product_spu.spu_id',
    name: 'product_spu.name',
    category: 'product_spu.category',
    picture: 'product_spu.picture',
    price: 'product_sku.price',
    stock: 'product_sku.stock',
    sellStatus: 'product_sku.sell_status',
    skuId: 'product_sku.sku_id',
    'skus[].id': 'product_sku.sku_id',
    'skus[].price': 'product_sku.price',
    'skus[].stock': 'product_sku.stock',
    'skus[].sellStatus': 'product_sku.sell_status',
    'skus[].spec': 'product_sku.spec',
    'skus[].upcCode': 'product_sku.code',
    'skus[].sourceFoodCode': 'product_sku.source_food_code',
    skus: 'product_spu.raw_json',
    'skus[]': 'product_spu.raw_json',
    spuCode: 'product_spu.spu_code',
    upcCode: 'product_sku.code',
  },
  discount_activity: {
    itemActId: 'discount_activity.platform_activity_id',
    actId: 'discount_activity.platform_activity_id',
    actStatus: 'discount_activity.status',
    startTime: 'discount_activity.start_at',
    endTime: 'discount_activity.end_at',
    poiId: 'discount_activity.store_id',
    acctName: 'discount_activity.raw_json',
    actPrice: 'discount_activity.raw_json',
    agentCharge: 'discount_activity.raw_json',
    applyCustomerList: 'discount_activity.raw_json',
    'applyCustomerList[]': 'discount_activity.raw_json',
    autoDelayDays: 'discount_activity.raw_json',
    controlTypeList: 'discount_activity.raw_json',
    createTime: 'discount_activity.raw_json',
    creator: 'discount_activity.raw_json',
    dayLimit: 'discount_activity.raw_json',
    discount: 'discount_activity.raw_json',
    itemName: 'discount_activity.raw_json',
    marketplaceId: 'discount_activity.raw_json',
    mtCharge: 'discount_activity.raw_json',
    operator: 'discount_activity.raw_json',
    orderLimit: 'discount_activity.raw_json',
    originalPrice: 'discount_activity.raw_json',
    period: 'discount_activity.raw_json',
    picLargeUrl: 'discount_activity.raw_json',
    poiCharge: 'discount_activity.raw_json',
    poiName: 'discount_activity.raw_json',
    settingType: 'discount_activity.raw_json',
    skuCode: 'discount_activity.raw_json',
    skuId: 'discount_activity.raw_json',
    sortIndex: 'discount_activity.raw_json',
    sortNumber: 'discount_activity.raw_json',
    source: 'discount_activity.raw_json',
    spec: 'discount_activity.raw_json',
    spuId: 'discount_activity.raw_json',
    upc: 'discount_activity.raw_json',
    updateTime: 'discount_activity.raw_json',
    weeks: 'discount_activity.raw_json',
  },
  discount_activity_sku: {
    itemActId: 'discount_activity_sku.activity_id',
    skuId: 'discount_activity_sku.sku_id',
    spuId: 'discount_activity_sku.spu_id',
    originalPrice: 'discount_activity_sku.before_price',
    actPrice: 'discount_activity_sku.applied_price',
    startTime: 'discount_activity_sku.effective_from',
    endTime: 'discount_activity_sku.effective_to',
    actStatus: 'discount_activity_sku.lifecycle_state',
    acctName: 'discount_activity_sku.raw_json',
    actId: 'discount_activity_sku.raw_json',
    agentCharge: 'discount_activity_sku.raw_json',
    applyCustomerList: 'discount_activity_sku.raw_json',
    'applyCustomerList[]': 'discount_activity_sku.raw_json',
    autoDelayDays: 'discount_activity_sku.raw_json',
    controlTypeList: 'discount_activity_sku.raw_json',
    createTime: 'discount_activity_sku.raw_json',
    creator: 'discount_activity_sku.raw_json',
    dayLimit: 'discount_activity_sku.raw_json',
    discount: 'discount_activity_sku.raw_json',
    itemName: 'discount_activity_sku.raw_json',
    marketplaceId: 'discount_activity_sku.raw_json',
    mtCharge: 'discount_activity_sku.raw_json',
    operator: 'discount_activity_sku.raw_json',
    orderLimit: 'discount_activity_sku.raw_json',
    period: 'discount_activity_sku.raw_json',
    picLargeUrl: 'discount_activity_sku.raw_json',
    poiCharge: 'discount_activity_sku.raw_json',
    poiId: 'discount_activity_sku.raw_json',
    poiName: 'discount_activity_sku.raw_json',
    settingType: 'discount_activity_sku.raw_json',
    skuCode: 'discount_activity_sku.raw_json',
    sortIndex: 'discount_activity_sku.raw_json',
    sortNumber: 'discount_activity_sku.raw_json',
    source: 'discount_activity_sku.raw_json',
    spec: 'discount_activity_sku.raw_json',
    upc: 'discount_activity_sku.raw_json',
    updateTime: 'discount_activity_sku.raw_json',
    weeks: 'discount_activity_sku.raw_json',
  },
  product_detail: {
    name: 'product_spu.name',
    category: 'product_spu.category',
    'basePic[].productPicInfo.picUrl': 'product_spu.picture',
    'skus[].productSku.productSkuPrice.price': 'product_sku.price',
    'skus[].productSku.productSkuStock.stock': 'product_sku.stock',
    'skus[].productSku.sellStatus': 'product_sku.sell_status',
  },
}

export class PlatformStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(SCHEMA)
  }

  capture(input = {}) {
    const platform = String(input.platform || 'meituan')
    const storeId = String(input.storeId || '')
    const source = String(input.source || '')
    const endpoint = String(input.endpoint || '')
    const entities = Array.isArray(input.entities) ? input.entities : []
    const at = Date.now()
    const runId = 'run-' + at + '-' + Math.random().toString(36).slice(2, 6)
    const rawBytes = entities.reduce((sum, entity) => sum + String(JSON.stringify(entity.raw || {})).length, 0)
    this.db.prepare('INSERT OR REPLACE INTO platform_capture_run (id, platform, store_id, source, endpoint, captured_at, item_count, raw_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(runId, platform, storeId, source, endpoint, at, entities.length, rawBytes)
    const upsert = this.db.prepare(`INSERT INTO platform_entity
      (id, run_id, platform, store_id, entity_type, platform_id, parent_id, raw_json, captured_at, source, hash, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(platform, store_id, entity_type, platform_id) DO UPDATE SET
        run_id=excluded.run_id, raw_json=excluded.raw_json, captured_at=excluded.captured_at,
        source=excluded.source, hash=excluded.hash, updated_at=excluded.updated_at`)
    const upsertField = this.db.prepare(`INSERT INTO platform_field
      (platform, entity_type, path, value_type, sample, occurrences, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(platform, entity_type, path) DO UPDATE SET
        value_type=excluded.value_type, sample=excluded.sample, occurrences=platform_field.occurrences + 1, last_seen=excluded.last_seen`)
    const insertValue = this.db.prepare(`INSERT OR REPLACE INTO platform_value_item
      (entity_id, platform, entity_type, path, array_index, value_json, value_type, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    let fields = 0
    this.db.exec('BEGIN')
    try {
      for (const entity of entities) {
        const entityType = String(entity.entityType || '')
        const platformId = String(entity.platformId || '')
        if (!entityType || !platformId) continue
        const raw = entity.raw !== undefined ? entity.raw : {}
        const json = JSON.stringify(raw)
        const hash = createHash('sha1').update(json).digest('hex')
        const id = platform + ':' + storeId + ':' + entityType + ':' + platformId
        upsert.run(id, runId, platform, storeId, entityType, platformId, String(entity.parentId || ''), json, at, source, hash, at)
        const found = []
        walkFields(raw, '', -1, found)
        this.db.prepare('DELETE FROM platform_value_item WHERE entity_id = ?').run(id)
        for (const entry of found) {
          upsertField.run(platform, entityType, entry.path, entry.type, entry.sample, at, at)
          insertValue.run(id, platform, entityType, entry.path, entry.arrayIndex, JSON.stringify(entry.value ?? null), entry.type, at)
          fields += 1
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { runId, entities: entities.length, fields, rawBytes }
  }

  fields(entityType = '', storeId = '') {
    const clauses = []
    const args = []
    if (entityType) { clauses.push('entity_type = ?'); args.push(String(entityType)) }
    if (storeId) { clauses.push('store_id = ?'); args.push(String(storeId)) }
    const sql = 'SELECT platform, entity_type AS entityType, path, value_type AS valueType, sample, occurrences, first_seen AS firstSeen, last_seen AS lastSeen FROM platform_field' +
      (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') + ' ORDER BY entity_type, path'
    return this.db.prepare(sql).all(...args)
  }

  entities(entityType = '', storeId = '', limit = 100) {
    const clauses = []
    const args = []
    if (entityType) { clauses.push('entity_type = ?'); args.push(String(entityType)) }
    if (storeId) { clauses.push('store_id = ?'); args.push(String(storeId)) }
    const sql = 'SELECT id, platform, store_id AS storeId, entity_type AS entityType, platform_id AS platformId, parent_id AS parentId, captured_at AS capturedAt, source, hash FROM platform_entity' +
      (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') + ' ORDER BY captured_at DESC LIMIT ?'
    args.push(Math.max(1, Math.min(2000, Number(limit) || 100)))
    return this.db.prepare(sql).all(...args)
  }

  entity(id) {
    const row = this.db.prepare('SELECT id, entity_type AS entityType, platform_id AS platformId, raw_json AS rawJson, captured_at AS capturedAt, source FROM platform_entity WHERE id = ?').get(String(id))
    if (!row) return null
    return { ...row, raw: JSON.parse(row.rawJson) }
  }

  values(entityId) {
    return this.db.prepare('SELECT path, array_index AS arrayIndex, value_json AS valueJson, value_type AS valueType, updated_at AS updatedAt FROM platform_value_item WHERE entity_id = ? ORDER BY path, array_index').all(String(entityId)).map(row => ({ path: row.path, arrayIndex: row.arrayIndex, value: JSON.parse(row.valueJson), valueType: row.valueType, updatedAt: row.updatedAt }))
  }

  backfillValues() {
    const rows = this.db.prepare('SELECT id, platform, entity_type AS entityType, raw_json AS rawJson, updated_at AS updatedAt FROM platform_entity').all()
    const insert = this.db.prepare('INSERT OR REPLACE INTO platform_value_item (entity_id, platform, entity_type, path, array_index, value_json, value_type, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    let values = 0
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM platform_value_item').run()
      for (const row of rows) {
        const raw = JSON.parse(row.rawJson)
        const found = []
        walkFields(raw, '', -1, found)
        for (const entry of found) {
          insert.run(row.id, row.platform, row.entityType, entry.path, entry.arrayIndex, JSON.stringify(entry.value ?? null), entry.type, row.updatedAt || Date.now())
          values += 1
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { entities: rows.length, values }
  }

  summary() {
    return {
      runs: this.db.prepare('SELECT COUNT(*) n FROM platform_capture_run').get().n,
      entities: this.db.prepare('SELECT COUNT(*) n FROM platform_entity').get().n,
      fields: this.db.prepare('SELECT COUNT(*) n FROM platform_field').get().n,
      values: this.db.prepare('SELECT COUNT(*) n FROM platform_value_item').get().n,
      entityTypes: this.db.prepare('SELECT entity_type AS entityType, COUNT(*) AS n FROM platform_entity GROUP BY entity_type ORDER BY n DESC').all(),
    }
  }

  dictionary(entityType = '') {
    return this.fields(entityType).map(field => ({
      ...field,
      sqlType: field.valueType === 'number' ? 'REAL' : (field.valueType === 'boolean' ? 'INTEGER' : 'TEXT'),
      target: PROJECTIONS[field.entityType]?.[field.path] || '',
      mapped: Boolean(PROJECTIONS[field.entityType]?.[field.path]),
    }))
  }

  projectionProposal(entityType = '') {
    const dictionary = this.dictionary(entityType)
    return {
      entityType,
      columns: dictionary.map(field => ({ path: field.path, type: field.sqlType, target: field.target, sample: field.sample, mapped: field.mapped })),
      totals: { fields: dictionary.length, mapped: dictionary.filter(field => field.mapped).length, unmapped: dictionary.filter(field => !field.mapped).length },
    }
  }

  projectionSql(entityType = '') {
    const proposal = this.projectionProposal(entityType)
    const tables = new Map()
    for (const column of proposal.columns) {
      if (!column.mapped) continue
      const [table, name] = column.target.split('.')
      if (!tables.has(table)) tables.set(table, new Map())
      tables.get(table).set(name, column.type)
    }
    const sql = [...tables.entries()].map(([table, columns]) => {
      const lines = [...columns.entries()].map(([name, type]) => '  ' + name + ' ' + type)
      lines.push('  raw_json TEXT NOT NULL DEFAULT \'{}\'')
      return 'CREATE TABLE IF NOT EXISTS ' + table + ' (\n' + lines.join(',\n') + '\n);'
    }).join('\n\n')
    return { entityType, sql, tables: [...tables.keys()], mapped: proposal.totals.mapped, unmapped: proposal.totals.unmapped }
  }

  applyProjection(entityType = '', confirm = false) {
    if (!confirm) throw new Error('confirm=true 才执行投影 DDL')
    const proposal = this.projectionProposal(entityType)
    if (!proposal.entityType) throw new Error('entityType 必填')
    const safe = entityType.replace(/[^a-zA-Z0-9_]/g, '_')
    const table = 'projection_' + safe
    const columns = new Map()
    for (const column of proposal.columns) {
      if (!column.mapped) continue
      const name = column.target.split('.')[1]
      if (name && name !== 'raw_json' && !['entity_id', 'platform_id', 'store_id', 'captured_at'].includes(name)) columns.set(name, column.type)
    }
    const lines = ['  entity_id TEXT PRIMARY KEY', '  platform_id TEXT NOT NULL DEFAULT \'\'', '  store_id TEXT NOT NULL DEFAULT \'\'', '  captured_at INTEGER NOT NULL DEFAULT 0']
    for (const [name, type] of columns) lines.push('  ' + name + ' ' + type)
    lines.push('  raw_json TEXT NOT NULL DEFAULT \'{}\'')
    this.db.exec('CREATE TABLE IF NOT EXISTS ' + table + ' (\n' + lines.join(',\n') + '\n);')
    const existing = new Set(this.db.prepare('PRAGMA table_info(' + table + ')').all().map(item => item.name))
    for (const [name, type] of columns) {
      if (!existing.has(name)) this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type)
    }
    this.db.exec('DELETE FROM ' + table)
    const rows = this.db.prepare('SELECT id, platform_id AS platformId, store_id AS storeId, raw_json AS rawJson, captured_at AS capturedAt FROM platform_entity WHERE entity_type = ?').all(entityType)
    const insert = this.db.prepare('INSERT OR REPLACE INTO ' + table + ' (entity_id, platform_id, store_id, captured_at, ' + [...columns.keys()].join(', ') + ', raw_json) VALUES (' + Array(5 + columns.size).fill('?').join(', ') + ')')
    let inserted = 0
    this.db.exec('BEGIN')
    try {
      for (const row of rows) {
        const raw = JSON.parse(row.rawJson)
        const values = []
        for (const name of columns.keys()) {
          const path = proposal.columns.find(column => column.mapped && column.target.split('.')[1] === name)?.path || ''
          values.push(projectValue(raw, path))
        }
        insert.run(row.id, row.platformId, row.storeId, row.capturedAt, ...values, row.rawJson)
        inserted += 1
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { table, columns: [...columns.keys()], rows: inserted }
  }

  close() {
    try { this.db.close() } catch {}
  }
}
