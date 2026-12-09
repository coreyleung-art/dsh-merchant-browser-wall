import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS action_run (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT '',
  action_id TEXT NOT NULL DEFAULT '',
  target_json TEXT NOT NULL DEFAULT '{}',
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  inverse_json TEXT NOT NULL DEFAULT '{}',
  baseline_json TEXT NOT NULL DEFAULT '{}',
  verify_primary TEXT NOT NULL DEFAULT '',
  verify_secondary TEXT NOT NULL DEFAULT '',
  verdict TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  change_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  created_at INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_action_run_action ON action_run(action_id, created_at DESC);
`

/**
 * 反写账本：记录每次动作的 before/after、正向验证、反向动作与证据。
 * 不替代平台写日志；它回答“能不能恢复、恢复到哪、凭什么说恢复成功”。
 */
export class ActionLedger {
  constructor(file) {
    this.db = new DatabaseSync(file)
    this.db.exec(SCHEMA)
  }

  begin(input = {}) {
    const id = String(input.id || `ar-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    this.db.prepare(`INSERT INTO action_run
      (id, platform, action_id, target_json, before_json, inverse_json, baseline_json, verify_primary, verify_secondary, change_id, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?)`).run(
      id,
      String(input.platform || ''),
      String(input.actionId || ''),
      JSON.stringify(input.target || {}),
      JSON.stringify(input.before || {}),
      JSON.stringify(input.inverse || {}),
      JSON.stringify(input.baseline || {}),
      String(input.verifyPrimary || ''),
      String(input.verifySecondary || ''),
      String(input.changeId || ''),
      Date.now(),
    )
    return this.get(id)
  }

  complete(id, patch = {}) {
    const current = this.get(id)
    if (!current) return null
    const after = patch.after !== undefined ? JSON.stringify(patch.after) : current.after_json
    const evidence = patch.evidence !== undefined ? JSON.stringify(patch.evidence) : current.evidence_json
    const verdict = patch.verdict !== undefined ? String(patch.verdict) : current.verdict
    const status = patch.status !== undefined ? String(patch.status) : 'completed'
    this.db.prepare(`UPDATE action_run
      SET after_json = ?, evidence_json = ?, verdict = ?, status = ?, completed_at = ?
      WHERE id = ?`).run(after, evidence, verdict, status, Date.now(), id)
    return this.get(id)
  }

  record(input = {}) {
    const run = this.begin(input)
    return this.complete(run.id, input)
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM action_run WHERE id = ?').get(String(id))
    return row || null
  }

  list(limit = 100) {
    return this.db.prepare('SELECT * FROM action_run ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(500, Number(limit) || 100)))
  }

  close() {
    this.db.close()
  }
}
