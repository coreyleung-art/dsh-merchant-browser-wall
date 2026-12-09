import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS product_spu (
  store_id TEXT NOT NULL,
  spu_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, spu_id)
);
CREATE TABLE IF NOT EXISTS product_sku (
  store_id TEXT NOT NULL,
  sku_id INTEGER NOT NULL,
  spu_id INTEGER NOT NULL,
  spec TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  sell_status INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, sku_id)
);
CREATE TABLE IF NOT EXISTS product_snapshot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id TEXT NOT NULL,
  captured_at INTEGER NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_product_snapshot_store_at ON product_snapshot(store_id, captured_at DESC);
CREATE TABLE IF NOT EXISTS store_tag (
  store_id TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  parent_id INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  level INTEGER NOT NULL DEFAULT 1,
  node_path TEXT NOT NULL DEFAULT '',
  product_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, tag_id)
);
CREATE TABLE IF NOT EXISTS product_tag_link (
  store_id TEXT NOT NULL,
  spu_id INTEGER NOT NULL,
  sku_id INTEGER NOT NULL DEFAULT 0,
  tag_id INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, spu_id, sku_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_product_tag_link_tag ON product_tag_link(store_id, tag_id);
CREATE TABLE IF NOT EXISTS canonical_product (
  canonical_id TEXT PRIMARY KEY,
  name_key TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS product_mapping (
  canonical_id TEXT NOT NULL,
  store_id TEXT NOT NULL,
  spu_id INTEGER NOT NULL,
  PRIMARY KEY (store_id, spu_id)
);
CREATE INDEX IF NOT EXISTS idx_product_mapping_canonical ON product_mapping(canonical_id);
CREATE TABLE IF NOT EXISTS product_mapping_lock (
  store_id TEXT NOT NULL,
  spu_id INTEGER NOT NULL,
  canonical_id TEXT NOT NULL,
  PRIMARY KEY (store_id, spu_id)
);
CREATE TABLE IF NOT EXISTS product_action (
  kind TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  risk_level INTEGER NOT NULL,
  max_automation_level INTEGER NOT NULL,
  requires_approval INTEGER NOT NULL,
  supports_rollback INTEGER NOT NULL,
  supports_multi_store INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);
`

export const PRODUCT_ACTIONS = [
  { kind: 'price.set', scope: 'sku', risk: 2, maxLevel: 7, approval: true, rollback: true, multiStore: true, description: '修改 SKU 价格' },
  { kind: 'stock.set', scope: 'sku', risk: 2, maxLevel: 7, approval: true, rollback: true, multiStore: true, description: '修改 SKU 库存' },
  { kind: 'shelf.set', scope: 'sku', risk: 3, maxLevel: 7, approval: true, rollback: true, multiStore: true, description: 'SKU 上下架' },
  { kind: 'tag.add', scope: 'sku', risk: 3, maxLevel: 5, approval: true, rollback: false, multiStore: true, description: '添加商品标签' },
  { kind: 'tag.remove', scope: 'sku', risk: 3, maxLevel: 5, approval: true, rollback: false, multiStore: true, description: '移除商品标签' },
  { kind: 'category.set', scope: 'spu', risk: 4, maxLevel: 5, approval: true, rollback: true, multiStore: true, description: '修改商品类目' },
  { kind: 'attr.set', scope: 'spu', risk: 4, maxLevel: 5, approval: true, rollback: false, multiStore: true, description: '修改商品属性' },
  { kind: 'title.set', scope: 'spu', risk: 5, maxLevel: 4, approval: true, rollback: true, multiStore: true, description: '修改商品标题' },
  { kind: 'image.set', scope: 'spu', risk: 5, maxLevel: 4, approval: true, rollback: true, multiStore: true, description: '修改商品图片' },
  { kind: 'detail.set', scope: 'spu', risk: 5, maxLevel: 4, approval: true, rollback: true, multiStore: true, description: '修改商品详情' },
  { kind: 'product.create', scope: 'spu', risk: 5, maxLevel: 4, approval: true, rollback: false, multiStore: true, description: '新建商品' },
  { kind: 'product.delete', scope: 'spu', risk: 5, maxLevel: 3, approval: true, rollback: false, multiStore: true, description: '删除商品' },
  { kind: 'category.create', scope: 'category', risk: 4, maxLevel: 4, approval: true, rollback: false, multiStore: true, description: '创建分类' },
  { kind: 'category.rename', scope: 'category', risk: 4, maxLevel: 4, approval: true, rollback: true, multiStore: true, description: '重命名分类' },
  { kind: 'category.sort', scope: 'category', risk: 4, maxLevel: 5, approval: true, rollback: true, multiStore: true, description: '分类排序' },
  { kind: 'category.delete', scope: 'category', risk: 5, maxLevel: 4, approval: true, rollback: false, multiStore: true, description: '删除分类' },
  { kind: 'category.assign', scope: 'spu', risk: 4, maxLevel: 5, approval: true, rollback: true, multiStore: true, description: '商品归类' },
  { kind: 'activity.create', scope: 'activity', risk: 4, maxLevel: 3, approval: true, rollback: false, multiStore: true, description: '创建折扣活动' },
  { kind: 'activity.edit', scope: 'activity', risk: 4, maxLevel: 3, approval: true, rollback: false, multiStore: true, description: '编辑折扣活动' },
  { kind: 'activity.start', scope: 'activity', risk: 4, maxLevel: 3, approval: true, rollback: true, multiStore: true, description: '开始活动' },
  { kind: 'activity.stop', scope: 'activity', risk: 4, maxLevel: 3, approval: true, rollback: true, multiStore: true, description: '停止活动' },
  { kind: 'activity.discount.amount', scope: 'activity', risk: 5, maxLevel: 3, approval: true, rollback: true, multiStore: true, description: '折扣金额调整' },
  { kind: 'activity.discount.rate', scope: 'activity', risk: 5, maxLevel: 3, approval: true, rollback: true, multiStore: true, description: '折扣率调整' },
  { kind: 'activity.scope.single', scope: 'activity', risk: 4, maxLevel: 3, approval: true, rollback: true, multiStore: true, description: '单商品活动' },
  { kind: 'activity.scope.multi', scope: 'activity', risk: 5, maxLevel: 4, approval: true, rollback: true, multiStore: true, description: '多商品活动' },
]

export class ProductStore {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(SCHEMA)
    this.ensureColumn('product_spu', 'spu_code', "TEXT NOT NULL DEFAULT ''")
    this.ensureColumn('product_spu', 'raw_json', "TEXT NOT NULL DEFAULT '{}'")
    this.ensureColumn('product_sku', 'source_food_code', "TEXT NOT NULL DEFAULT ''")
    this.ensureColumn('product_sku', 'raw_json', "TEXT NOT NULL DEFAULT '{}'")
    this.ensureViews()
    this.seedActions()
  }

  ensureViews() {
    this.db.exec(`CREATE VIEW IF NOT EXISTS v_product_sku AS
      SELECT s.store_id, s.sku_id, s.spu_id, s.spec, s.code, s.source_food_code, s.price, s.stock, s.sell_status,
        p.name, p.category, p.picture, p.spu_code
      FROM product_sku s JOIN product_spu p ON p.store_id = s.store_id AND p.spu_id = s.spu_id`)
  }

  ensureColumn(table, column, definition) {
    const columns = this.db.prepare('PRAGMA table_info(' + table + ')').all().map(item => item.name)
    if (!columns.includes(column)) this.db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition)
  }

  seedActions() {
    const stmt = this.db.prepare(`INSERT INTO product_action
      (kind, scope, risk_level, max_automation_level, requires_approval, supports_rollback, supports_multi_store, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind) DO UPDATE SET
      scope=excluded.scope, risk_level=excluded.risk_level, max_automation_level=excluded.max_automation_level,
      requires_approval=excluded.requires_approval, supports_rollback=excluded.supports_rollback,
      supports_multi_store=excluded.supports_multi_store, description=excluded.description`)
    for (const action of PRODUCT_ACTIONS) {
      stmt.run(action.kind, action.scope, action.risk, action.maxLevel, action.approval ? 1 : 0, action.rollback ? 1 : 0, action.multiStore ? 1 : 0, action.description)
    }
  }

  upsertSnapshot(payload) {
    if (!payload || !payload.storeId) return { inserted: 0 }
    const at = Number(payload.at) || Date.now()
    const products = Array.isArray(payload.products) ? payload.products : []
    const spu = this.db.prepare(`INSERT INTO product_spu (store_id, spu_id, name, category, picture, spu_code, raw_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id, spu_id) DO UPDATE SET name=excluded.name, category=excluded.category, picture=excluded.picture, spu_code=excluded.spu_code, raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    const sku = this.db.prepare(`INSERT INTO product_sku (store_id, sku_id, spu_id, spec, code, source_food_code, raw_json, price, stock, sell_status, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id, sku_id) DO UPDATE SET spu_id=excluded.spu_id, spec=excluded.spec, code=excluded.code,
      source_food_code=excluded.source_food_code, raw_json=excluded.raw_json, price=excluded.price, stock=excluded.stock, sell_status=excluded.sell_status, updated_at=excluded.updated_at`)
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM product_sku WHERE store_id = ?').run(payload.storeId)
      this.db.prepare('DELETE FROM product_spu WHERE store_id = ?').run(payload.storeId)
      let count = 0
      for (const product of products) {
        const spuId = Number(product.id) || 0
        if (!spuId) continue
        spu.run(payload.storeId, spuId, String(product.name || ''), String(product.category || ''), String(product.picture || ''), String(product.spuCode || ''), JSON.stringify(product), at)
        const skus = Array.isArray(product.skus) && product.skus.length > 0 ? product.skus : [{ id: product.skuId || 0, spec: '', price: product.price, stock: product.stock, sellStatus: product.sellStatus, upcCode: product.upcCode }]
        for (const item of skus) {
          const skuId = Number(item.id) || 0
          if (!skuId) continue
          sku.run(payload.storeId, skuId, spuId, String(item.spec || ''), String(item.upcCode || product.upcCode || product.spuCode || ''), String(item.sourceFoodCode || ''), JSON.stringify(item), Number(item.price || product.price) || 0, Number(item.stock || product.stock) || 0, Number(item.sellStatus ?? product.sellStatus) || 0, at)
          count += 1
        }
      }
      this.db.prepare('INSERT INTO product_snapshot (store_id, captured_at, total, payload_json) VALUES (?, ?, ?, ?)').run(payload.storeId, at, Number(payload.total) || products.length, JSON.stringify(payload))
      this.db.prepare('DELETE FROM product_snapshot WHERE store_id = ? AND id NOT IN (SELECT id FROM product_snapshot WHERE store_id = ? ORDER BY captured_at DESC LIMIT 20)').run(payload.storeId, payload.storeId)
      this.db.exec('COMMIT')
      return { inserted: count, at }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  syncFromDir(dir, readJson) {
    if (!fs.existsSync(dir)) return { files: 0, inserted: 0 }
    let files = 0
    let inserted = 0
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      try {
        const payload = readJson(path.join(dir, name))
        const result = this.upsertSnapshot(payload)
        files += 1
        inserted += result.inserted
      } catch {}
    }
    return { files, inserted }
  }

  status() {
    const counts = this.db.prepare(`SELECT
      (SELECT COUNT(*) FROM product_spu) AS spus,
      (SELECT COUNT(*) FROM product_sku) AS skus,
      (SELECT COUNT(*) FROM product_snapshot) AS snapshots,
      (SELECT COUNT(*) FROM product_action) AS actions`).get()
    const stores = this.db.prepare('SELECT store_id AS storeId, COUNT(*) AS skus, MAX(updated_at) AS updatedAt FROM product_sku GROUP BY store_id ORDER BY store_id').all()
    return { ...counts, stores, file: this.db.location || '' }
  }

  rebuildCanonical() {
    const rows = this.db.prepare('SELECT store_id AS storeId, spu_id AS spuId, name, category, picture FROM product_spu').all()
    const locks = new Map(this.db.prepare('SELECT store_id AS storeId, spu_id AS spuId, canonical_id AS canonicalId FROM product_mapping_lock').all().map(item => [item.storeId + ':' + item.spuId, item.canonicalId]))
    const normalize = value => String(value || '').toLowerCase().replace(/[\s\-_/，。,.!！?？、（）()【】\[\]]/g, '')
    const groups = new Map()
    for (const row of rows) {
      const lock = locks.get(row.storeId + ':' + row.spuId)
      const key = lock ? 'lock:' + lock : normalize(row.name)
      if (!key || key === 'lock:') continue
      if (!groups.has(key)) groups.set(key, { key, lock, name: row.name, categories: new Map(), rows: [] })
      const group = groups.get(key)
      group.rows.push(row)
      const category = String(row.category || '').trim()
      if (category) group.categories.set(category, (group.categories.get(category) || 0) + 1)
    }
    const at = Date.now()
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM product_mapping').run()
      for (const group of groups.values()) {
        const canonicalId = group.lock || ('cp-' + createHash('sha1').update(group.key).digest('hex').slice(0, 16))
        const category = [...group.categories.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || ''
        const existing = this.db.prepare('SELECT name FROM canonical_product WHERE canonical_id = ?').get(canonicalId)
        this.db.prepare(`INSERT INTO canonical_product (canonical_id, name_key, name, category, tags, created_at, updated_at)
          VALUES (?, ?, ?, ?, '', ?, ?)
          ON CONFLICT(canonical_id) DO UPDATE SET category=excluded.category, updated_at=excluded.updated_at`)
          .run(canonicalId, group.lock ? 'lock:' + canonicalId : group.key, existing?.name || group.name, category, at, at)
        for (const row of group.rows) {
          this.db.prepare('INSERT OR REPLACE INTO product_mapping (canonical_id, store_id, spu_id) VALUES (?, ?, ?)').run(canonicalId, row.storeId, row.spuId)
        }
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { canonical: groups.size, mappings: rows.length }
  }

  listCanonical(query = {}) {
    const clauses = []
    const args = []
    if (query.keyword) { clauses.push('(c.name LIKE ? OR c.category LIKE ?)'); args.push(`%${query.keyword}%`, `%${query.keyword}%`) }
    const limit = Math.max(1, Math.min(2000, Number(query.limit) || 500))
    const canons = this.db.prepare(`SELECT canonical_id AS canonicalId, name, category, tags, updated_at AS updatedAt
      FROM canonical_product c ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''}
      ORDER BY c.name LIMIT ?`).all(...args, limit)
    const mappingStmt = this.db.prepare(`SELECT m.store_id AS storeId, m.spu_id AS spuId, p.name, p.category, p.picture
      FROM product_mapping m JOIN product_spu p ON p.store_id=m.store_id AND p.spu_id=m.spu_id
      WHERE m.canonical_id = ?`)
    const skuStmt = this.db.prepare(`SELECT sku_id AS skuId, spec, code, price, stock, sell_status AS sellStatus
      FROM product_sku WHERE store_id = ? AND spu_id = ? ORDER BY sku_id`)
    return canons.map(canonical => {
      const variants = mappingStmt.all(canonical.canonicalId).map(mapping => {
        const skus = skuStmt.all(mapping.storeId, mapping.spuId)
        const prices = skus.map(item => Number(item.price) || 0)
        return {
          storeId: mapping.storeId, spuId: mapping.spuId, name: mapping.name,
          category: mapping.category, picture: mapping.picture,
          priceMin: prices.length ? Math.min(...prices) : 0,
          priceMax: prices.length ? Math.max(...prices) : 0,
          stock: skus.reduce((sum, item) => sum + (Number(item.stock) || 0), 0),
          sellStatus: skus.every(item => Number(item.sellStatus) === 1) ? 1 : 0,
          skus,
        }
      })
      const prices = variants.flatMap(item => item.skus.map(sku => Number(sku.price) || 0)).filter(Boolean)
      return { ...canonical, storeCount: new Set(variants.map(item => item.storeId)).size, priceMin: prices.length ? Math.min(...prices) : 0, priceMax: prices.length ? Math.max(...prices) : 0, variants }
    })
  }

  updateCanonical(canonicalId, patch = {}) {
    const id = String(canonicalId || '').trim()
    if (!id) throw new Error('canonicalId 必填')
    const current = this.db.prepare('SELECT canonical_id AS canonicalId FROM canonical_product WHERE canonical_id = ?').get(id)
    if (!current) throw new Error('统一商品不存在')
    if (patch.category !== undefined) this.db.prepare('UPDATE canonical_product SET category = ?, updated_at = ? WHERE canonical_id = ?').run(String(patch.category || ''), Date.now(), id)
    if (patch.tags !== undefined) this.db.prepare('UPDATE canonical_product SET tags = ?, updated_at = ? WHERE canonical_id = ?').run(String(patch.tags || ''), Date.now(), id)
    return this.db.prepare('SELECT canonical_id AS canonicalId, name, category, tags, updated_at AS updatedAt FROM canonical_product WHERE canonical_id = ?').get(id)
  }

  mergeCanonical(sourceIds = [], targetId = '') {
    const target = String(targetId || '').trim()
    const sources = [...new Set((Array.isArray(sourceIds) ? sourceIds : []).map(String).filter(id => id && id !== target))]
    if (!target || sources.length === 0) throw new Error('需要目标商品和至少一个来源商品')
    if (!this.db.prepare('SELECT 1 FROM canonical_product WHERE canonical_id = ?').get(target)) throw new Error('目标统一商品不存在')
    this.db.exec('BEGIN')
    try {
      for (const source of sources) {
        const mappings = this.db.prepare('SELECT store_id AS storeId, spu_id AS spuId FROM product_mapping WHERE canonical_id = ?').all(source)
        for (const mapping of mappings) {
          this.db.prepare('UPDATE product_mapping SET canonical_id = ? WHERE store_id = ? AND spu_id = ?').run(target, mapping.storeId, mapping.spuId)
          this.db.prepare('INSERT OR REPLACE INTO product_mapping_lock (store_id, spu_id, canonical_id) VALUES (?, ?, ?)').run(mapping.storeId, mapping.spuId, target)
        }
        this.db.prepare('DELETE FROM canonical_product WHERE canonical_id = ?').run(source)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return this.db.prepare('SELECT canonical_id AS canonicalId, name, category, tags FROM canonical_product WHERE canonical_id = ?').get(target)
  }

  splitCanonical(canonicalId = '', storeId = '', spuId = 0) {
    const source = String(canonicalId || '').trim()
    const store = String(storeId || '').trim()
    const spu = Number(spuId) || 0
    if (!source || !store || !spu) throw new Error('canonicalId、storeId、spuId 必填')
    const row = this.db.prepare('SELECT name, category, picture FROM product_spu WHERE store_id = ? AND spu_id = ?').get(store, spu)
    if (!row) throw new Error('门店商品不存在')
    const canonicalIdNew = 'cp-manual-' + createHash('sha1').update(source + ':' + store + ':' + spu).digest('hex').slice(0, 16)
    const at = Date.now()
    this.db.exec('BEGIN')
    try {
      this.db.prepare(`INSERT OR REPLACE INTO canonical_product (canonical_id, name_key, name, category, tags, created_at, updated_at)
        VALUES (?, ?, ?, ?, '', ?, ?)`).run(canonicalIdNew, 'manual:' + canonicalIdNew, row.name, row.category || '', at, at)
      this.db.prepare('UPDATE product_mapping SET canonical_id = ? WHERE store_id = ? AND spu_id = ?').run(canonicalIdNew, store, spu)
      this.db.prepare('INSERT OR REPLACE INTO product_mapping_lock (store_id, spu_id, canonical_id) VALUES (?, ?, ?)').run(store, spu, canonicalIdNew)
      const remaining = this.db.prepare('SELECT COUNT(*) AS n FROM product_mapping WHERE canonical_id = ?').get(source).n
      if (remaining === 0) this.db.prepare('DELETE FROM canonical_product WHERE canonical_id = ?').run(source)
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return this.db.prepare('SELECT canonical_id AS canonicalId, name, category, tags FROM canonical_product WHERE canonical_id = ?').get(canonicalIdNew)
  }

  listSpu(storeId = '', spuId = 0) {
    const spu = this.db.prepare('SELECT store_id AS storeId, spu_id AS spuId, name, category, picture, updated_at AS updatedAt FROM product_spu WHERE store_id = ? AND spu_id = ?').get(String(storeId), Number(spuId))
    if (!spu) return null
    const skus = this.db.prepare('SELECT sku_id AS skuId, spec, code, price, stock, sell_status AS sellStatus FROM product_sku WHERE store_id = ? AND spu_id = ? ORDER BY sku_id').all(String(storeId), Number(spuId))
    return { ...spu, skus }
  }

  getSkuState(storeId, skuId) {
    return this.db.prepare(`SELECT store_id AS storeId, sku_id AS skuId, spu_id AS spuId, spec, code, price, stock, sell_status AS sellStatus, name, category, picture
      FROM v_product_sku WHERE store_id = ? AND sku_id = ? LIMIT 1`).get(String(storeId), Number(skuId)) || null
  }

  listSkus(query = {}) {
    const where = []
    const args = []
    if (query.storeId) { where.push('s.store_id = ?'); args.push(String(query.storeId)) }
    if (query.keyword) { where.push('(s.code LIKE ? OR s.name LIKE ?)'); args.push(`%${query.keyword}%`, `%${query.keyword}%`) }
    if (Number(query.tagId) > 0) {
      const tagIds = this.tagDescendantIds(query.storeId, Number(query.tagId))
      const placeholders = tagIds.map(function mark() { return '?'; }).join(',')
      where.push('EXISTS (SELECT 1 FROM product_tag_link t WHERE t.store_id = s.store_id AND t.spu_id = s.spu_id AND t.tag_id IN (' + placeholders + '))')
      args.push(...tagIds)
    }
    const limit = Math.max(1, Math.min(5000, Number(query.limit) || 100))
    const sql = `SELECT s.store_id AS storeId, s.sku_id AS skuId, s.spu_id AS spuId, s.spec, s.code, s.price, s.stock, s.sell_status AS sellStatus, s.name, s.category, s.picture
      FROM v_product_sku s
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.store_id, s.name LIMIT ?`
    args.push(limit)
    return this.db.prepare(sql).all(...args)
  }

  actionCatalog() {
    return this.db.prepare('SELECT kind, scope, risk_level AS riskLevel, max_automation_level AS maxLevel, requires_approval AS requiresApproval, supports_rollback AS supportsRollback, supports_multi_store AS supportsMultiStore, description FROM product_action ORDER BY risk_level, kind').all()
  }

  replaceTags(storeId, nodes = []) {
    const at = Date.now()
    const insert = this.db.prepare(`INSERT INTO store_tag (store_id, tag_id, parent_id, name, level, node_path, product_count, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(store_id, tag_id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, level=excluded.level, node_path=excluded.node_path, product_count=excluded.product_count, updated_at=excluded.updated_at`)
    let count = 0
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM store_tag WHERE store_id = ?').run(String(storeId))
      for (const node of Array.isArray(nodes) ? nodes : []) {
        const tagId = Number(node.id || node.tagId) || 0
        if (!tagId) continue
        insert.run(String(storeId), tagId, Number(node.parentId) || 0, String(node.name || ''), Number(node.level) || 1, String(node.nodePath || node.name || ''), Number(node.productCount) || 0, at)
        count += 1
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { tags: count }
  }

  listTags(storeId) {
    return this.db.prepare('SELECT tag_id AS id, parent_id AS parentId, name, level, node_path AS nodePath, product_count AS productCount FROM store_tag WHERE store_id = ? ORDER BY parent_id, level, name').all(String(storeId))
  }

  tagDescendantIds(storeId, tagId) {
    const tags = this.listTags(storeId)
    const id = Number(tagId) || 0
    if (!id) return []
    const out = new Set([id])
    let changed = true
    while (changed) {
      changed = false
      for (const tag of tags) {
        if (out.has(Number(tag.parentId)) && !out.has(Number(tag.id))) {
          out.add(Number(tag.id))
          changed = true
        }
      }
    }
    return [...out]
  }

  replaceTagLinks(storeId, links = []) {
    const at = Date.now()
    const insert = this.db.prepare('INSERT OR REPLACE INTO product_tag_link (store_id, spu_id, sku_id, tag_id, updated_at) VALUES (?, ?, ?, ?, ?)')
    let count = 0
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM product_tag_link WHERE store_id = ?').run(String(storeId))
      for (const link of Array.isArray(links) ? links : []) {
        const spuId = Number(link.spuId) || 0
        const tagId = Number(link.tagId) || 0
        if (!spuId || !tagId) continue
        insert.run(String(storeId), spuId, Number(link.skuId) || 0, tagId, at)
        count += 1
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw error
    }
    return { links: count }
  }

  listProductTagLinks(storeId, spuId = 0) {
    if (Number(spuId) > 0) return this.db.prepare('SELECT spu_id AS spuId, sku_id AS skuId, tag_id AS tagId FROM product_tag_link WHERE store_id = ? AND spu_id = ?').all(String(storeId), Number(spuId))
    return this.db.prepare('SELECT spu_id AS spuId, sku_id AS skuId, tag_id AS tagId FROM product_tag_link WHERE store_id = ?').all(String(storeId))
  }

  upsertTagLink(storeId, spuId, skuId, tagId) {
    this.db.prepare('INSERT OR REPLACE INTO product_tag_link (store_id, spu_id, sku_id, tag_id, updated_at) VALUES (?, ?, ?, ?, ?)').run(String(storeId), Number(spuId) || 0, Number(skuId) || 0, Number(tagId) || 0, Date.now())
  }

  removeTagLink(storeId, spuId, skuId, tagId) {
    this.db.prepare('DELETE FROM product_tag_link WHERE store_id = ? AND spu_id = ? AND sku_id = ? AND tag_id = ?').run(String(storeId), Number(spuId) || 0, Number(skuId) || 0, Number(tagId) || 0)
  }

  updateSkuState(storeId, skuId, patch = {}) {
    const price = Number.isFinite(Number(patch.price)) ? Number(patch.price) : null
    const stock = Number.isFinite(Number(patch.stock)) ? Number(patch.stock) : null
    const sellStatus = Number.isFinite(Number(patch.sellStatus)) ? Number(patch.sellStatus) : null
    const result = this.db.prepare(`UPDATE product_sku SET
      price = COALESCE(?, price),
      stock = COALESCE(?, stock),
      sell_status = COALESCE(?, sell_status),
      updated_at = ?
      WHERE store_id = ? AND sku_id = ?`).run(price, stock, sellStatus, Date.now(), String(storeId), Number(skuId))
    return { changes: result.changes }
  }

  updateSpuCategory(storeId, spuId, categoryName) {
    this.db.prepare('UPDATE product_spu SET category = ? WHERE store_id = ? AND spu_id = ?').run(String(categoryName || ''), String(storeId), Number(spuId) || 0)
  }

  dataStatus(storeId) {
    const snapshot = this.db.prepare('SELECT MAX(captured_at) AS at FROM product_snapshot WHERE store_id = ?').get(String(storeId))?.at || 0
    const tags = this.db.prepare('SELECT MAX(updated_at) AS at, COUNT(*) AS count FROM store_tag WHERE store_id = ?').get(String(storeId))
    const links = this.db.prepare('SELECT MAX(updated_at) AS at, COUNT(*) AS count FROM product_tag_link WHERE store_id = ?').get(String(storeId))
    const products = this.db.prepare('SELECT COUNT(*) AS count FROM product_spu WHERE store_id = ?').get(String(storeId))
    return { snapshotAt: Number(snapshot) || 0, tagAt: Number(tags?.at) || 0, tagCount: Number(tags?.count) || 0, linkAt: Number(links?.at) || 0, linkCount: Number(links?.count) || 0, productCount: Number(products?.count) || 0 }
  }

  close() {
    try { this.db.close() } catch {}
  }
}
