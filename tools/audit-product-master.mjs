import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
const n = sql => db.prepare(sql).get().n
console.log(JSON.stringify({
  crossGroups: n('SELECT COUNT(*) n FROM (SELECT canonical_id FROM product_mapping GROUP BY canonical_id HAVING COUNT(DISTINCT store_id) > 1)'),
  emptyName: n("SELECT COUNT(*) n FROM canonical_product WHERE name = ''"),
  orphanCanonical: n('SELECT COUNT(*) n FROM canonical_product c WHERE NOT EXISTS (SELECT 1 FROM product_mapping m WHERE m.canonical_id = c.canonical_id)'),
}))
db.close()
