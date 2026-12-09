import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS model_registry (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  target_roi REAL NOT NULL DEFAULT 1.5,
  hourly_cost REAL NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL DEFAULT 0,
  ended_at INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS model_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id TEXT NOT NULL,
  store_id TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  requests INTEGER NOT NULL DEFAULT 0,
  tokens INTEGER NOT NULL DEFAULT 0,
  traffic INTEGER NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  ad_spend REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  meta_json TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_usage_model_start ON model_usage(model_id, start_at DESC);
CREATE INDEX IF NOT EXISTS idx_model_usage_store_start ON model_usage(store_id, start_at DESC);
`

const round = value => Math.round((Number(value) || 0) * 1000000) / 1000000
const bucketKey = (ms, bucket) => {
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return bucket === 'day' ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:00`
}

export class ModelTelemetryStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(SCHEMA)
    const columns = this.db.prepare('PRAGMA table_info(model_usage)').all().map(column => column.name)
    if (!columns.includes('external_id')) {
      this.db.exec('ALTER TABLE model_usage ADD COLUMN external_id TEXT')
      this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_model_usage_external ON model_usage(external_id) WHERE external_id IS NOT NULL')
    }
  }

  upsertModel(input = {}) {
    const id = String(input.id || '').trim() || 'model-' + Date.now().toString(36)
    const at = Date.now()
    const stmt = this.db.prepare(`INSERT INTO model_registry
      (id, name, version, category, status, target_roi, hourly_cost, started_at, ended_at, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, version=excluded.version, category=excluded.category,
      status=excluded.status, target_roi=excluded.target_roi, hourly_cost=excluded.hourly_cost,
      started_at=excluded.started_at, ended_at=excluded.ended_at, notes=excluded.notes, updated_at=excluded.updated_at`)
    stmt.run(id, String(input.name || id), String(input.version || ''), String(input.category || ''), String(input.status || 'active'), Number(input.targetRoi) || 1.5, Number(input.hourlyCost) || 0, Number(input.startedAt) || at, Number(input.endedAt) || 0, String(input.notes || ''), at, at)
    return this.getModel(id)
  }

  getModel(id) {
    return this.db.prepare('SELECT * FROM model_registry WHERE id = ?').get(String(id)) || null
  }

  listModels() {
    return this.db.prepare('SELECT * FROM model_registry ORDER BY updated_at DESC').all()
  }

  recordUsage(input = {}) {
    const modelId = String(input.modelId || '').trim()
    if (!modelId) throw new Error('modelId 必填')
    if (!this.getModel(modelId)) throw new Error('模型不存在：' + modelId)
    const externalId = String(input.externalId || '').trim()
    if (externalId) {
      const existing = this.db.prepare('SELECT id, model_id AS modelId, duration_ms AS durationMs FROM model_usage WHERE external_id = ?').get(externalId)
      if (existing) return { ...existing, duplicate: true }
    }
    const startAt = Number(input.startAt) || Date.now()
    const endAt = Number(input.endAt) || startAt
    const durationMs = Math.max(0, Number(input.durationMs) || (endAt - startAt))
    const stmt = this.db.prepare(`INSERT INTO model_usage
      (model_id, store_id, channel, start_at, end_at, duration_ms, requests, tokens, traffic, conversions, revenue, ad_spend, cost, meta_json, external_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const info = stmt.run(modelId, String(input.storeId || ''), String(input.channel || ''), startAt, endAt, durationMs, Number(input.requests) || 0, Number(input.tokens) || 0, Number(input.traffic) || 0, Number(input.conversions) || 0, Number(input.revenue) || 0, Number(input.adSpend) || 0, Number(input.cost) || 0, JSON.stringify(input.meta || {}), externalId || null, Date.now())
    return { id: Number(info.lastInsertRowid), modelId, durationMs, duplicate: false }
  }

  importUsageDirectory(dir, defaults = {}) {
    if (!dir || !fs.existsSync(dir)) return { files: 0, imported: 0, duplicates: 0, errors: [] }
    const files = fs.readdirSync(dir).filter(name => name.endsWith('.jsonl'))
    let imported = 0
    let duplicates = 0
    const errors = []
    for (const name of files) {
      const lines = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).filter(Boolean)
      for (const line of lines) {
        try {
          const record = JSON.parse(line)
          const paymentModel = String(record.model || record.upstreamModel || 'unknown')
          const provider = String(record.provider || 'unknown')
          const modelId = provider + '-' + paymentModel
          if (!this.getModel(modelId)) this.upsertModel({ id: modelId, name: paymentModel, version: provider, category: 'llm', notes: 'imported from api-router usage' })
          const at = Number(record.at) || Date.now()
          const latency = Number(record.latencyMs) || 0
          const result = this.recordUsage({
            modelId,
            externalId: String(record.id || provider + ':' + at + ':' + Math.random()),
            storeId: String(defaults.storeId || ''),
            channel: String(defaults.channel || ''),
            startAt: at - latency,
            endAt: at,
            durationMs: latency,
            requests: 1,
            tokens: Number(record.totalTokens) || 0,
            cost: Number(record.cost) || 0,
            meta: { source: 'api-router', provider, model: paymentModel, status: record.status, latencyMs: latency },
          })
          if (result.duplicate) duplicates += 1
          else imported += 1
        } catch (error) {
          errors.push({ file: name, error: error instanceof Error ? error.message : String(error) })
        }
      }
    }
    return { files: files.length, imported, duplicates, errors: errors.slice(0, 20) }
  }

  attributeUsage(id, storeId, channel = '') {
    const usageId = Number(id)
    if (!Number.isInteger(usageId) || usageId <= 0) throw new Error('usage id 无效')
    const result = this.db.prepare('UPDATE model_usage SET store_id = ?, channel = ? WHERE id = ?').run(String(storeId || ''), String(channel || ''), usageId)
    if (!result.changes) throw new Error('用量记录不存在')
    return this.db.prepare('SELECT id, model_id AS modelId, store_id AS storeId, channel, start_at AS startAt, end_at AS endAt, duration_ms AS durationMs FROM model_usage WHERE id = ?').get(usageId)
  }

  roiReport(input = {}) {
    const modelId = String(input.modelId || '').trim()
    const to = Number(input.to) || Date.now()
    const from = Number(input.from) || (to - 7 * 86400000)
    const bucket = input.bucket === 'day' ? 'day' : 'hour'
    const model = modelId ? this.getModel(modelId) : null
    const storeId = String(input.storeId || '').trim()
    const clauses = ['start_at >= ?', 'start_at <= ?']
    const args = [from, to]
    if (modelId) { clauses.push('model_id = ?'); args.push(modelId) }
    if (storeId) { clauses.push('store_id = ?'); args.push(storeId) }
    const rows = this.db.prepare('SELECT * FROM model_usage WHERE ' + clauses.join(' AND ') + ' ORDER BY start_at ASC').all(...args)
    const targetRoi = Number(model?.target_roi) || 1.5
    const buckets = new Map()
    for (const row of rows) {
      const key = bucketKey(row.start_at, bucket)
      if (!buckets.has(key)) buckets.set(key, { bucket: key, modelIds: new Set(), durationMs: 0, requests: 0, tokens: 0, traffic: 0, conversions: 0, revenue: 0, adSpend: 0, cost: 0, records: 0 })
      const item = buckets.get(key)
      item.modelIds.add(row.model_id)
      item.durationMs += Number(row.duration_ms) || 0
      item.requests += Number(row.requests) || 0
      item.tokens += Number(row.tokens) || 0
      item.traffic += Number(row.traffic) || 0
      item.conversions += Number(row.conversions) || 0
      item.revenue += Number(row.revenue) || 0
      item.adSpend += Number(row.ad_spend) || 0
      item.cost += Number(row.cost) || 0
      item.records += 1
    }
    const enrich = item => {
      const spend = item.adSpend + item.cost
      const contribution = item.revenue - spend
      const roi = spend > 0 ? contribution / spend : null
      const roas = item.adSpend > 0 ? item.revenue / item.adSpend : null
      return {
        ...item,
        modelIds: [...item.modelIds],
        durationHours: round(item.durationMs / 3600000),
        spend: round(spend),
        contribution: round(contribution),
        roi: roi === null ? null : round(roi),
        roas: roas === null ? null : round(roas),
        revenuePerHour: item.durationMs > 0 ? round(item.revenue / (item.durationMs / 3600000)) : null,
        costPerRequest: item.requests > 0 ? round(spend / item.requests) : null,
        costPerTraffic: item.traffic > 0 ? round(spend / item.traffic) : null,
        targetRoi,
        profitable: roi !== null && contribution > 0 && roi >= targetRoi,
        breakEvenRoi: 0,
      }
    }
    const series = [...buckets.values()].map(enrich)
    const totalsRaw = series.reduce((acc, item) => {
      for (const key of ['durationMs', 'requests', 'tokens', 'traffic', 'conversions', 'revenue', 'adSpend', 'cost']) acc[key] += Number(item[key]) || 0
      acc.records += item.records
      return acc
    }, { durationMs: 0, requests: 0, tokens: 0, traffic: 0, conversions: 0, revenue: 0, adSpend: 0, cost: 0, records: 0, modelIds: new Set() })
    return { model, from, to, bucket, targetRoi, series, totals: enrich({ ...totalsRaw, modelIds: totalsRaw.modelIds || new Set() }), recordCount: rows.length }
  }

  status() {
    const models = this.db.prepare('SELECT COUNT(*) AS models FROM model_registry').get()
    const usage = this.db.prepare('SELECT COUNT(*) AS records, COALESCE(SUM(duration_ms),0) AS durationMs, COALESCE(SUM(revenue),0) AS revenue, COALESCE(SUM(ad_spend),0) AS adSpend, COALESCE(SUM(cost),0) AS cost FROM model_usage').get()
    return { ...models, ...usage, file: this.db.location || '' }
  }

  close() {
    try { this.db.close() } catch {}
  }
}
