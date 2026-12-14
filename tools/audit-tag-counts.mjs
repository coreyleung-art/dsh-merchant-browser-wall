import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
const rows = db.prepare(`
  select t.store_id, t.name, t.product_count, count(distinct l.spu_id) as links
  from store_tag t
  left join product_tag_link l on l.store_id = t.store_id and l.tag_id = t.tag_id
  where t.product_count > 0
  group by t.store_id, t.tag_id
  having abs(t.product_count - count(distinct l.spu_id)) > 0
  order by abs(t.product_count - count(distinct l.spu_id)) desc
  limit 20
`).all()
console.log(rows)
