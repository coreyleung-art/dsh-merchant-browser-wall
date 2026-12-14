import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/platform.db')
const row = db.prepare("select raw_json from platform_entity where entity_type = 'product_detail' limit 1").get()
if (!row) {
  console.log('no product_detail')
} else {
  const raw = JSON.parse(row.raw_json)
  const keys = Object.keys(raw).filter(key => /categor|class|tag/i.test(key))
  console.log(keys)
  for (const key of keys) console.log(key, JSON.stringify(raw[key]).slice(0, 800))
}
