import { DatabaseSync } from 'node:sqlite'
const base = 'C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/'
const p = new DatabaseSync(base + 'product.db')
const d = new DatabaseSync(base + 'discount.db')
const pl = new DatabaseSync(base + 'platform.db')
const one = (db, sql) => { try { return db.prepare(sql).get() } catch (error) { return { error: error.message } } }
console.log('product', one(p, 'select count(*) n from product_spu'), one(p, 'select count(*) n from product_sku'), one(p, "select count(*) n from product_spu where raw_json='{}' or raw_json is null"), one(p, "select count(*) n from product_sku where raw_json='{}' or raw_json is null"))
console.log('discount', one(d, 'select count(*) n from discount_activity'), one(d, 'select count(*) n from discount_activity_sku'), one(d, 'select count(*) n from discount_activity_version'), one(d, 'select count(*) n from discount_price_observation'), one(d, 'select count(*) n from discount_sku_event'), one(d, "select count(*) n from discount_activity where raw_json='{}' or raw_json is null"), one(d, "select count(*) n from discount_activity_sku where raw_json='{}' or raw_json is null"))
console.log('platform', one(pl, 'select count(*) n from platform_entity'), one(pl, 'select count(*) n from platform_value'), pl.prepare("select name from sqlite_master where type='table' and name like 'projection_%'").all(), one(pl, 'select count(*) n from projection_product_list_item'), one(pl, 'select count(*) n from projection_discount_activity'), one(pl, 'select count(*) n from projection_discount_activity_sku'))
console.log('names', d.prepare('select name from discount_activity limit 3').all())
