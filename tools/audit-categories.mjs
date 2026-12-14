import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
const stores = db.prepare('select s.store_id, count(distinct s.spu_id) spu, count(*) sku, count(distinct p.category) categories from product_sku s join product_spu p on p.store_id=s.store_id and p.spu_id=s.spu_id group by s.store_id').all()
console.log('STORES', stores)
for (const store of stores) {
  const rows = db.prepare(`select p.category, count(distinct s.spu_id) spu, count(*) sku from product_sku s join product_spu p on p.store_id=s.store_id and p.spu_id=s.spu_id where s.store_id=? group by p.category order by spu desc`).all(store.store_id)
  console.log('\nSTORE', store.store_id, rows)
}
console.log('\nCANONICAL', db.prepare('select count(*) n, count(distinct category) categories from canonical_product').get())
console.log(db.prepare('select category, count(*) n from canonical_product group by category order by n desc limit 20').all())
console.log('\nMISSING', db.prepare("select store_id, count(*) n from product_spu where category='' or category is null group by store_id").all())
