import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS ux_session (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  viewport_w INTEGER NOT NULL DEFAULT 0,
  viewport_h INTEGER NOT NULL DEFAULT 0,
  entry_view TEXT NOT NULL DEFAULT '',
  event_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ux_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  view TEXT NOT NULL DEFAULT '',
  store_id TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  ok INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  x REAL,
  y REAL,
  vw INTEGER NOT NULL DEFAULT 0,
  vh INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_ux_event_at ON ux_event(at DESC);
CREATE INDEX IF NOT EXISTS idx_ux_event_kind_at ON ux_event(kind, at DESC);
CREATE INDEX IF NOT EXISTS idx_ux_event_view_at ON ux_event(view, at DESC);
CREATE INDEX IF NOT EXISTS idx_ux_event_session ON ux_event(session_id, at DESC);
CREATE TABLE IF NOT EXISTS ux_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

const MAX_STRING = 320
const MAX_EVENTS = 600
const RETENTION_DAYS = 30

function text(value, max = MAX_STRING) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max)
}

function integer(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : fallback
}

function numberOrNull(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function timestamp(value) {
  const number = Number(value)
  if (Number.isFinite(number) && number > 0) return Math.round(number)
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function dayStart(value) {
  if (!value) return 0
  const parsed = Date.parse(String(value))
  return Number.isFinite(parsed) ? parsed : 0
}

export class UxTelemetryStore {
  constructor(filePath) {
    this.filePath = filePath
    this.db = new DatabaseSync(filePath)
    this.db.exec(SCHEMA)
    this.insertEvent = this.db.prepare(`
      INSERT INTO ux_event (session_id, at, kind, view, store_id, target, action, ok, duration_ms, x, y, vw, vh, error, meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    this.upsertSession = this.db.prepare(`
      INSERT INTO ux_session (id, started_at, last_seen_at, user_agent, viewport_w, viewport_h, entry_view, event_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        last_seen_at = excluded.last_seen_at,
        viewport_w = excluded.viewport_w,
        viewport_h = excluded.viewport_h,
        event_count = ux_session.event_count + excluded.event_count
    `)
    this.pruneAt = 0
  }

  append(session = {}, events = []) {
    const sessionId = text(session.id, 96)
    if (!sessionId) return { inserted: 0 }
    const list = Array.isArray(events) ? events.slice(0, MAX_EVENTS) : []
    if (list.length === 0) return { inserted: 0 }
    const firstAt = list.map((event) => timestamp(event.at)).filter(Boolean).sort()[0] || Date.now()
    const lastAt = list.map((event) => timestamp(event.at)).filter(Boolean).sort().at(-1) || firstAt
    const viewport = session.viewport && typeof session.viewport === 'object' ? session.viewport : {}
    this.upsertSession.run(
      sessionId,
      integer(session.startedAt, firstAt),
      lastAt,
      text(session.userAgent, 500),
      integer(viewport.width),
      integer(viewport.height),
      text(session.entryView, 64),
      list.length,
    )
    let inserted = 0
    this.db.exec('BEGIN')
    try {
      for (const event of list) {
        const at = timestamp(event.at) || lastAt
        const kind = text(event.kind, 40) || 'event'
        const x = numberOrNull(event.x)
        const y = numberOrNull(event.y)
        this.insertEvent.run(
          sessionId,
          at,
          kind,
          text(event.view, 64),
          text(event.storeId, 96),
          text(event.target, 240),
          text(event.action, 240),
          event.ok === false ? 0 : 1,
          integer(event.durationMs),
          x,
          y,
          integer(event.vw),
          integer(event.vh),
          text(event.error, 500),
          text(event.meta, 1000),
        )
        inserted += 1
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    this.maybePrune()
    return { inserted }
  }

  maybePrune() {
    const now = Date.now()
    if (now - this.pruneAt < 3_600_000) return
    this.pruneAt = now
    const cutoff = now - RETENTION_DAYS * 86400_000
    this.db.prepare('DELETE FROM ux_event WHERE at < ?').run(cutoff)
    this.db.prepare('DELETE FROM ux_session WHERE last_seen_at < ?').run(cutoff)
  }

  range(query = {}) {
    const to = timestamp(query.to) || Date.now()
    const from = timestamp(query.from) || (to - 7 * 86400_000)
    return { from, to }
  }

  viewFilter(query = {}) {
    return text(query.view, 64)
  }

  summary(query = {}) {
    const { from, to } = this.range(query)
    const view = this.viewFilter(query)
    const where = view ? 'WHERE at BETWEEN ? AND ? AND view = ?' : 'WHERE at BETWEEN ? AND ?'
    const params = view ? [from, to, view] : [from, to]
    const totals = this.db.prepare(`
      SELECT
        COUNT(*) AS events,
        COUNT(DISTINCT session_id) AS sessions,
        SUM(CASE WHEN kind = 'click' THEN 1 ELSE 0 END) AS clicks,
        SUM(CASE WHEN kind = 'move' THEN 1 ELSE 0 END) AS moves,
        SUM(CASE WHEN kind = 'api' THEN 1 ELSE 0 END) AS api_calls,
        SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors,
        AVG(CASE WHEN kind = 'api' THEN duration_ms END) AS avg_api_ms
      FROM ux_event ${where}
    `).get(...params) || {}
    const byKind = this.db.prepare(`SELECT kind, COUNT(*) AS count FROM ux_event ${where} GROUP BY kind ORDER BY count DESC`).all(...params)
    const byView = this.db.prepare(`SELECT view, COUNT(*) AS count FROM ux_event ${where} GROUP BY view ORDER BY count DESC`).all(...params)
    const byHour = this.db.prepare(`
      SELECT CAST((at - ?) / 3600000 AS INTEGER) AS hour, COUNT(*) AS count
      FROM ux_event ${where} GROUP BY hour ORDER BY hour
    `).all(from, ...params)
    const topTargets = this.db.prepare(`
      SELECT target, COUNT(*) AS count, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors
      FROM ux_event ${where} AND kind = 'click' AND target != ''
      GROUP BY target ORDER BY count DESC LIMIT 20
    `).all(...params)
    const topErrors = this.db.prepare(`
      SELECT error, COUNT(*) AS count, MAX(at) AS last_at
      FROM ux_event ${where} AND ok = 0 AND error != ''
      GROUP BY error ORDER BY count DESC LIMIT 20
    `).all(...params)
    const apiDurations = this.db.prepare(`
      SELECT duration_ms FROM ux_event ${where} AND kind = 'api' AND duration_ms > 0 ORDER BY duration_ms ASC
    `).all(...params).map((row) => Number(row.duration_ms)).filter((value) => Number.isFinite(value) && value > 0)
    const apiP95 = apiDurations.length === 0 ? 0 : apiDurations[Math.min(apiDurations.length - 1, Math.floor(apiDurations.length * 0.95))]
    const apiCalls = Number(totals.api_calls || 0)
    const apiOk = this.db.prepare(`SELECT COUNT(*) AS count FROM ux_event ${where} AND kind = 'api' AND ok = 1`).get(...params)?.count || 0
    const events = Number(totals.events || 0)
    const errors = Number(totals.errors || 0)
    const recentErrors = this.db.prepare(`
      SELECT at, kind, view, store_id, target, action, error
      FROM ux_event ${where} AND ok = 0
      ORDER BY at DESC LIMIT 30
    `).all(...params)
    return {
      range: { from, to, days: Math.max(1, Math.round((to - from) / 86400_000)) },
      view,
      totals: {
        events: Number(totals.events || 0),
        sessions: Number(totals.sessions || 0),
        clicks: Number(totals.clicks || 0),
        moves: Number(totals.moves || 0),
        apiCalls: Number(totals.api_calls || 0),
        errors: Number(totals.errors || 0),
        avgApiMs: Math.round(Number(totals.avg_api_ms || 0)),
        apiSuccessRate: apiCalls === 0 ? null : Number(((Number(apiOk) / apiCalls) * 100).toFixed(1)),
        apiP95Ms: apiP95,
        errorRate: events === 0 ? 0 : Number(((errors / events) * 100).toFixed(1)),
      },
      byKind,
      byView,
      byHour,
      topTargets,
      topErrors,
      recentErrors,
    }
  }

  heatmap(query = {}) {
    const { from, to } = this.range(query)
    const kind = ['click', 'move', 'pointer', 'scroll'].includes(query.kind) ? query.kind : 'click'
    const view = this.viewFilter(query)
    const bins = Math.max(12, Math.min(80, integer(query.bins, 40)))
    const where = view ? 'WHERE at BETWEEN ? AND ? AND view = ?' : 'WHERE at BETWEEN ? AND ?'
    const params = view ? [from, to, view] : [from, to]
    const rows = this.db.prepare(`
      SELECT x, y, vw, vh, COUNT(*) AS count
      FROM ux_event ${where} AND kind = ? AND x IS NOT NULL AND y IS NOT NULL AND vw > 0 AND vh > 0
      GROUP BY CAST(x * ? / vw AS INTEGER), CAST(y * ? / vh AS INTEGER)
      ORDER BY count DESC LIMIT 6000
    `).all(...params, kind, bins, bins)
    let max = 0
    const points = []
    for (const row of rows) {
      const count = Number(row.count || 0)
      if (count <= 0) continue
      if (count > max) max = count
      points.push({
        x: Math.max(0, Math.min(1, Number(row.x) / Math.max(1, Number(row.vw)))),
        y: Math.max(0, Math.min(1, Number(row.y) / Math.max(1, Number(row.vh)))),
        count,
      })
    }
    return { range: { from, to }, kind, view, bins, max, points }
  }

  events(query = {}) {
    const { from, to } = this.range(query)
    const limit = Math.max(1, Math.min(500, integer(query.limit, 100)))
    const view = this.viewFilter(query)
    const params = view ? [from, to, view, limit] : [from, to, limit]
    const where = view ? 'WHERE at BETWEEN ? AND ? AND view = ?' : 'WHERE at BETWEEN ? AND ?'
    return this.db.prepare(`
      SELECT id, session_id, at, kind, view, store_id, target, action, ok, duration_ms, x, y, vw, vh, error, meta
      FROM ux_event ${where} ORDER BY at DESC LIMIT ?
    `).all(...params)
  }

  close() {
    try { this.db.close() } catch {}
  }
}
