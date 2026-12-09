import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS discount_activity (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_activity_id TEXT NOT NULL,
  activity_type TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unknown',
  start_at INTEGER NOT NULL DEFAULT 0,
  end_at INTEGER NOT NULL DEFAULT 0,
  current_version INTEGER NOT NULL DEFAULT 1,
  exclusive INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'platform',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_id, platform, platform_activity_id)
);
CREATE TABLE IF NOT EXISTS discount_activity_version (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  rules_json TEXT NOT NULL DEFAULT '{}',
  scope_json TEXT NOT NULL DEFAULT '{}',
  raw_json TEXT NOT NULL DEFAULT '{}',
  effective_from INTEGER NOT NULL DEFAULT 0,
  effective_to INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  UNIQUE(activity_id, version)
);
CREATE TABLE IF NOT EXISTS discount_activity_sku (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  activity_version INTEGER NOT NULL DEFAULT 1,
  store_id TEXT NOT NULL,
  sku_id INTEGER NOT NULL,
  spu_id INTEGER NOT NULL DEFAULT 0,
  coupling_mode TEXT NOT NULL DEFAULT 'platform',
  desired_state TEXT NOT NULL DEFAULT 'attached',
  observed_state TEXT NOT NULL DEFAULT 'attached',
  lifecycle_state TEXT NOT NULL DEFAULT 'applied',
  priority INTEGER NOT NULL DEFAULT 0,
  stackable INTEGER NOT NULL DEFAULT 0,
  before_price REAL NOT NULL DEFAULT 0,
  applied_price REAL NOT NULL DEFAULT 0,
  expected_price REAL NOT NULL DEFAULT 0,
  floor_price REAL NOT NULL DEFAULT 0,
  operation_id TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  observed_at INTEGER NOT NULL DEFAULT 0,
  effective_from INTEGER NOT NULL DEFAULT 0,
  effective_to INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(activity_id, store_id, sku_id)
);
CREATE INDEX IF NOT EXISTS idx_discount_sku_store ON discount_activity_sku(store_id, sku_id);
CREATE TABLE IF NOT EXISTS discount_sku_event (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_state TEXT NOT NULL DEFAULT '',
  to_state TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  actor TEXT NOT NULL DEFAULT '',
  operation_id TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS discount_price_observation (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  sku_id INTEGER NOT NULL,
  activity_id TEXT NOT NULL DEFAULT '',
  current_price REAL NOT NULL DEFAULT 0,
  activity_price REAL NOT NULL DEFAULT 0,
  expected_price REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'platform',
  raw_json TEXT NOT NULL DEFAULT '{}',
  observed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS discount_rule (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  name TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL DEFAULT '{}',
  activity_template_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`

const idOf = value => String(value || '').trim()
const activityKey = (storeId, platformActivityId) => String(storeId) + ':' + String(platformActivityId)

export class DiscountStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(SCHEMA)
    this.ensureColumn('discount_activity', 'raw_json', "TEXT NOT NULL DEFAULT '{}'")
    this.ensureColumn('discount_activity_sku', 'raw_json', "TEXT NOT NULL DEFAULT '{}'")
    this.ensureViews()
  }

  ensureColumn(table, column, definition) {
    const columns = this.db.prepare('PRAGMA table_info(' + table + ')').all().map(item => item.name)
    if (!columns.includes(column)) this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition)
  }

  ensureViews() {
    this.db.exec(`CREATE VIEW IF NOT EXISTS v_discount_sku AS
      SELECT l.store_id AS storeId, l.sku_id AS skuId, l.spu_id AS spuId,
        l.activity_id AS activityId, l.activity_version AS activityVersion,
        a.name AS activityName, a.status AS activityStatus, a.start_at AS startAt, a.end_at AS endAt,
        l.desired_state AS desiredState, l.observed_state AS observedState, l.lifecycle_state AS lifecycleState,
        l.coupling_mode AS couplingMode, l.priority, l.stackable,
        l.before_price AS beforePrice, l.applied_price AS appliedPrice, l.expected_price AS expectedPrice,
        l.floor_price AS floorPrice, l.last_error AS lastError, l.observed_at AS observedAt,
        l.raw_json AS linkRawJson
      FROM discount_activity_sku l JOIN discount_activity a ON a.id = l.activity_id`)
  }

  captureRows(rows = []) {
    const at = Date.now()
    let activities = 0
    let links = 0
    let events = 0
    const upsertActivity = this.db.prepare(`INSERT INTO discount_activity
      (id, store_id, platform, platform_activity_id, activity_type, name, status, start_at, end_at, current_version, exclusive, priority, source, raw_json, created_at, updated_at)
      VALUES (?, ?, 'meituan', ?, ?, ?, ?, ?, ?, 1, 0, 0, 'platform', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, status=excluded.status, start_at=excluded.start_at, end_at=excluded.end_at, raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    const upsertLink = this.db.prepare(`INSERT INTO discount_activity_sku
      (id, activity_id, activity_version, store_id, sku_id, spu_id, coupling_mode, desired_state, observed_state, lifecycle_state, priority, stackable, before_price, applied_price, expected_price, floor_price, operation_id, last_error, observed_at, effective_from, effective_to, raw_json, created_at, updated_at)
      VALUES (?, ?, 1, ?, ?, ?, 'platform', 'attached', 'attached', ?, 0, 0, ?, ?, ?, 0, '', '', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(activity_id, store_id, sku_id) DO UPDATE SET observed_state='attached', lifecycle_state=excluded.lifecycle_state, before_price=excluded.before_price, applied_price=excluded.applied_price, expected_price=excluded.expected_price, observed_at=excluded.observed_at, raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    const linkId = (activityId, storeId, skuId) => activityId + ':' + storeId + ':' + skuId
    const existingLink = this.db.prepare('SELECT applied_price AS appliedPrice, expected_price AS expectedPrice FROM discount_activity_sku WHERE activity_id = ? AND store_id = ? AND sku_id = ?')
    const insertEvent = this.db.prepare(`INSERT INTO discount_sku_event (id, link_id, event_type, from_state, to_state, payload_json, actor, operation_id, at) VALUES (?, ?, ?, ?, ?, ?, 'platform', '', ?)`)
    const upsertVersion = this.db.prepare(`INSERT OR REPLACE INTO discount_activity_version
      (id, activity_id, version, rules_json, scope_json, raw_json, effective_from, effective_to, created_at, created_by)
      VALUES (?, ?, ?, '{}', '{}', ?, ?, ?, ?, 'platform')`)
    const latestVersion = this.db.prepare('SELECT version, raw_json AS rawJson FROM discount_activity_version WHERE activity_id = ? ORDER BY version DESC LIMIT 1')
    const updateActivityVersion = this.db.prepare('UPDATE discount_activity SET current_version = ?, updated_at = ? WHERE id = ?')
    const updateLinkVersion = this.db.prepare('UPDATE discount_activity_sku SET activity_version = ? WHERE activity_id = ?')
    const insertObservation = this.db.prepare(`INSERT INTO discount_price_observation
      (id, store_id, sku_id, activity_id, current_price, activity_price, expected_price, source, raw_json, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'platform', ?, ?)`)
    const latestObservation = this.db.prepare('SELECT expected_price AS expectedPrice FROM discount_price_observation WHERE store_id = ? AND sku_id = ? AND activity_id = ? ORDER BY observed_at DESC LIMIT 1')
    const updateLinkObserved = this.db.prepare(`UPDATE discount_activity_sku
      SET observed_state = ?, lifecycle_state = ?, desired_state = CASE WHEN ? = 'detached' THEN 'detached' ELSE desired_state END, observed_at = ?, updated_at = ?
      WHERE activity_id = ? AND store_id = ? AND sku_id = ?`)
    const versionByActivity = new Map()
    this.db.exec('BEGIN')
    try {
      for (const row of Array.isArray(rows) ? rows : []) {
        const storeId = idOf(row.storeId)
        const activityIdRaw = idOf(row.activityId)
        const skuId = Number(row.skuId) || 0
        if (!storeId || !activityIdRaw || !skuId) continue
        const activityId = activityKey(storeId, activityIdRaw)
        const startAt = Number(row.startAt) || 0
        const endAt = Number(row.endAt) || 0
        const status = String(row.status || 'active')
        const fallbackName = row.activityName || (row.productName ? ('折扣活动 · ' + String(row.productName).slice(0, 24)) : ('折扣活动 ' + activityIdRaw))
        upsertActivity.run(activityId, storeId, activityIdRaw, String(row.activityType || 'discount'), String(fallbackName), status, startAt, endAt, JSON.stringify(row), at, at)
        let version = versionByActivity.get(activityId)
        if (!version) {
          const snapshot = {
            platformActivityId: activityIdRaw,
            status,
            startAt,
            endAt,
            weeks: String(row.weeks || ''),
            period: String(row.period || ''),
          }
          const snapshotJson = JSON.stringify(snapshot)
          const latest = latestVersion.get(activityId)
          if (!latest || latest.rawJson !== snapshotJson) {
            version = latest ? Number(latest.version) + 1 : 1
            upsertVersion.run(activityId + ':v' + version, activityId, version, snapshotJson, startAt, endAt, at)
            updateActivityVersion.run(version, at, activityId)
            updateLinkVersion.run(version, activityId)
          } else {
            version = Number(latest.version)
          }
          versionByActivity.set(activityId, version)
        }
        activities += 1
        const before = Number(row.originalPrice) || 0
        const applied = Number(row.discountPrice) || Number(row.expectedPrice) || 0
        const previousObservation = latestObservation.get(storeId, skuId, activityId)
        if (!previousObservation || Number(previousObservation.expectedPrice) !== applied) {
          insertObservation.run('obs-' + at + '-' + Math.random().toString(36).slice(2, 6), storeId, skuId, activityId, before, applied, applied, JSON.stringify(row), at)
        }
        const previous = existingLink.get(activityId, storeId, skuId)
        const offline = /已下线|下线|已结束/.test(status)
        const observed = offline ? 'detached' : 'attached'
        const lifecycle = offline ? 'removed' : (endAt > 0 && endAt < at ? 'expired' : (startAt > at ? 'applied' : 'active'))
        upsertLink.run(linkId(activityId, storeId, skuId), activityId, storeId, skuId, Number(row.spuId) || 0, lifecycle, before, applied, applied, at, startAt, endAt, JSON.stringify(row), at, at)
        updateLinkObserved.run(observed, lifecycle, observed, at, at, activityId, storeId, skuId)
        updateLinkVersion.run(version, activityId)
        links += 1
        if (!previous || Number(previous.appliedPrice) !== applied || Number(previous.expectedPrice) !== applied) {
          insertEvent.run('dev-' + at + '-' + Math.random().toString(36).slice(2, 6), linkId(activityId, storeId, skuId), previous ? 'observed_price_change' : 'captured', previous ? 'attached' : '', 'attached', JSON.stringify({ before: previous?.appliedPrice || 0, after: applied }), at)
          events += 1
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { activities, links, events }
  }

  listSkuLinks(storeId, skuIds = []) {
    const ids = [...new Set((Array.isArray(skuIds) ? skuIds : []).map(Number).filter(Boolean))].slice(0, 200)
    if (!storeId || ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(',')
    return this.db.prepare(`SELECT l.storeId AS storeId, l.skuId AS skuId, l.activityId AS activityId, l.activityVersion AS activityVersion,
      l.desiredState AS desiredState, l.observedState AS observedState, l.lifecycleState AS lifecycleState,
      l.beforePrice AS beforePrice, l.appliedPrice AS appliedPrice, l.expectedPrice AS expectedPrice,
      l.lastError AS lastError, l.observedAt AS observedAt,
      l.activityName AS activityName, l.activityStatus AS activityStatus, l.startAt AS startAt, l.endAt AS endAt
      FROM v_discount_sku l
      WHERE l.storeId = ? AND l.skuId IN (${placeholders}) ORDER BY l.observedAt DESC`).all(storeId, ...ids)
  }

  activitySkus(activityId) {
    return this.db.prepare(`SELECT store_id AS storeId, sku_id AS skuId, desired_state AS desiredState, observed_state AS observedState, lifecycle_state AS lifecycleState, applied_price AS appliedPrice, expected_price AS expectedPrice, last_error AS lastError FROM discount_activity_sku WHERE activity_id = ? ORDER BY sku_id`).all(String(activityId))
  }

  listLinks(limit = 200) {
    return this.db.prepare(`SELECT storeId, skuId, activityId, activityName, activityStatus, startAt, endAt,
      desiredState, observedState, lifecycleState, beforePrice, appliedPrice, expectedPrice, lastError, observedAt
      FROM v_discount_sku ORDER BY observedAt DESC LIMIT ?`).all(Math.max(1, Math.min(1000, Number(limit) || 200)))
  }

  markDetached(activityId, storeId, skuId, error = '') {
    const at = Date.now()
    const info = this.db.prepare('SELECT id, desired_state AS desiredState, observed_state AS observedState FROM discount_activity_sku WHERE activity_id = ? AND store_id = ? AND sku_id = ?').get(String(activityId), String(storeId), Number(skuId))
    if (!info) throw new Error('活动-SKU 关系不存在')
    this.db.prepare("UPDATE discount_activity_sku SET desired_state = 'detached', observed_state = 'detached', lifecycle_state = 'removed', last_error = ?, observed_at = ?, updated_at = ? WHERE id = ?").run(String(error || ''), at, at, info.id)
    this.db.prepare(`INSERT INTO discount_sku_event (id, link_id, event_type, from_state, to_state, payload_json, actor, operation_id, at) VALUES (?, ?, 'offline', ?, 'detached', ?, 'agent', '', ?)`)
      .run('dev-' + at + '-' + Math.random().toString(36).slice(2, 6), info.id, info.observedState, JSON.stringify({ activityId, storeId, skuId, error: String(error || '') }), at)
    return { linkId: info.id, desiredState: 'detached', observedState: 'detached', lifecycleState: 'removed' }
  }

  backfillActivityNames() {    const rows = this.db.prepare("SELECT id, platform_activity_id AS platformActivityId, raw_json AS rawJson FROM discount_activity WHERE name = '' OR name LIKE '活动 %' OR name LIKE '折扣活动 %'").all()
    const update = this.db.prepare('UPDATE discount_activity SET name = ?, updated_at = ? WHERE id = ?')
    let changed = 0
    for (const row of rows) {
      let raw = {}
      try { raw = JSON.parse(row.rawJson || '{}') } catch {}
      const productName = String(raw.itemName || raw.productName || '').trim()
      const name = productName ? ('折扣活动 · ' + productName.slice(0, 24)) : ('折扣活动 ' + row.platformActivityId)
      update.run(name, Date.now(), row.id)
      changed += 1
    }
    return { changed }
  }

  planLinks(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const activityId = String(input.activityId || '').trim()
    const mode = input.mode === 'detach' ? 'detach' : 'attach'
    const skuIds = [...new Set((Array.isArray(input.skuIds) ? input.skuIds : []).map(Number).filter(Boolean))].slice(0, 200)
    if (!storeId || !activityId || skuIds.length === 0) throw new Error('storeId、activityId、skuIds 必填')
    const activity = this.db.prepare('SELECT id, status, start_at AS startAt, end_at AS endAt FROM discount_activity WHERE id = ?').get(activityId)
    if (!activity) throw new Error('活动不存在')
    const results = skuIds.map(skuId => {
      const link = this.db.prepare('SELECT id, desired_state AS desiredState, observed_state AS observedState, lifecycle_state AS lifecycleState, applied_price AS appliedPrice, expected_price AS expectedPrice FROM discount_activity_sku WHERE activity_id = ? AND store_id = ? AND sku_id = ?').get(activityId, storeId, skuId)
      const blockers = []
      if (activity.end_at > 0 && activity.end_at < Date.now()) blockers.push('ACTIVITY_EXPIRED')
      if (mode === 'attach') {
        if (link && link.observedState === 'attached') blockers.push('ALREADY_ATTACHED')
        if (!link) blockers.push('PLATFORM_APPLY_UNAVAILABLE')
      } else {
        if (!link) blockers.push('NOT_ATTACHED')
        if (link && link.observedState !== 'attached') blockers.push('NOT_OBSERVED_ATTACHED')
      }
      return {
        storeId, skuId, activityId, mode,
        currentDesired: link?.desiredState || 'detached',
        currentObserved: link?.observedState || 'unknown',
        lifecycleState: link?.lifecycleState || 'unknown',
        beforePrice: link?.appliedPrice || 0,
        expectedPrice: link?.expectedPrice || 0,
        blockers,
        executable: blockers.length === 0,
      }
    })
    return { activityId, mode, results, totals: { total: results.length, executable: results.filter(item => item.executable).length, blocked: results.filter(item => !item.executable).length } }
  }

  setDesiredState(input = {}) {
    const storeId = String(input.storeId || '').trim()
    const activityId = String(input.activityId || '').trim()
    const skuId = Number(input.skuId) || 0
    const desiredState = input.desiredState === 'attached' ? 'attached' : 'detached'
    if (!storeId || !activityId || !skuId) throw new Error('storeId、activityId、skuId 必填')
    const link = this.db.prepare('SELECT id, desired_state AS desiredState FROM discount_activity_sku WHERE activity_id = ? AND store_id = ? AND sku_id = ?').get(activityId, storeId, skuId)
    if (!link) throw new Error('活动-SKU 关系不存在')
    const at = Date.now()
    this.db.prepare('UPDATE discount_activity_sku SET desired_state = ?, updated_at = ? WHERE id = ?').run(desiredState, at, link.id)
    this.db.prepare(`INSERT INTO discount_sku_event (id, link_id, event_type, from_state, to_state, payload_json, actor, operation_id, at) VALUES (?, ?, 'desired_state', ?, ?, ?, ?, ?, ?)`)
      .run('dev-' + at + '-' + Math.random().toString(36).slice(2, 6), link.id, link.desiredState, desiredState, JSON.stringify({ source: 'manual' }), String(input.actor || 'agent'), String(input.operationId || ''), at)
    return { linkId: link.id, desiredState, observedState: this.db.prepare('SELECT observed_state AS observedState FROM discount_activity_sku WHERE id = ?').get(link.id).observedState }
  }

  summary() {
    return {
      activities: this.db.prepare('SELECT COUNT(*) n FROM discount_activity').get().n,
      links: this.db.prepare('SELECT COUNT(*) n FROM discount_activity_sku').get().n,
      activeLinks: this.db.prepare("SELECT COUNT(*) n FROM discount_activity_sku WHERE lifecycle_state = 'active'").get().n,
      events: this.db.prepare('SELECT COUNT(*) n FROM discount_sku_event').get().n,
    }
  }

  close() {
    try { this.db.close() } catch {}
  }
}
