import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProductStore } from '../product-db.js'

const source = 'C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-canonical-'))
const file = path.join(dir, 'product.db')
fs.copyFileSync(source, file)
const store = new ProductStore(file)
try {
  store.rebuildCanonical()
  const groups = store.listCanonical({ limit: 20 })
  if (groups.length < 2) throw new Error('not enough groups')
  const target = groups[0].canonicalId
  const sourceId = groups[1].canonicalId
  store.mergeCanonical([sourceId], target)
  const merged = store.listCanonical({ keyword: groups[0].name, limit: 20 }).find(group => group.canonicalId === target)
  if (!merged || merged.storeCount < 1) throw new Error('merge failed')
  const variant = merged.variants[0]
  const split = store.splitCanonical(target, variant.storeId, variant.spuId)
  const after = store.listCanonical({ limit: 2000 })
  const splitGroup = after.find(group => group.canonicalId === split.canonicalId)
  if (!splitGroup) throw new Error('split failed')
  console.log(JSON.stringify({ target, sourceId, mergedStores: merged.storeCount, split: split.canonicalId, sourceStillExists: after.some(group => group.canonicalId === sourceId) }))
} finally {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
