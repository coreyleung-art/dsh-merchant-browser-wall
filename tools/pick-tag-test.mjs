import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
console.log('current tags', db.prepare("select t.tag_id, t.name from product_tag_link l join store_tag t on t.store_id = l.store_id and t.tag_id = l.tag_id where l.store_id = 'mw-11' and l.sku_id = 46427328743").all())
console.log('pink link', db.prepare("select count(*) n from product_tag_link where store_id = 'mw-11' and sku_id = 46427328743 and tag_id = 1775711913").get())
