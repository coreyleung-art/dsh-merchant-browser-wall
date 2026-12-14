import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/platform.db')
const row = db.prepare("select raw_json from platform_entity where entity_type = 'product_list_item' limit 1").get()
if (!row) console.log('no product')
else {
  const raw = JSON.parse(row.raw_json)
  console.log(Object.keys(raw))
  for (const key of Object.keys(raw).filter(key => /tag|group|categor/i.test(key))) console.log(key, JSON.stringify(raw[key]).slice(0, 1200))
}
