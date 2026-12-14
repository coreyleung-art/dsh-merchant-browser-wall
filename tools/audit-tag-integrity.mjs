import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/product.db')
const stores = db.prepare('select store_id, count(distinct spu_id) spu, count(*) sku from product_sku group by store_id order by store_id').all()
const report = []
for (const store of stores) {
  const tags = db.prepare('select count(*) n from store_tag where store_id = ?').get(store.store_id).n
  const roots = db.prepare('select count(*) n from store_tag where store_id = ? and parent_id = 0').get(store.store_id).n
  const links = db.prepare('select count(*) n, count(distinct spu_id) spus, count(distinct tag_id) tags from product_tag_link where store_id = ?').get(store.store_id)
  const unlinked = db.prepare(`
    select count(distinct s.spu_id) n from product_sku s
    where s.store_id = ? and not exists (
      select 1 from product_tag_link l where l.store_id = s.store_id and l.spu_id = s.spu_id
    )
  `).get(store.store_id).n
  const orphanLinks = db.prepare(`
    select count(*) n from product_tag_link l
    where l.store_id = ? and not exists (
      select 1 from store_tag t where t.store_id = l.store_id and t.tag_id = l.tag_id
    )
  `).get(store.store_id).n
  const emptyRoots = db.prepare(`
    select count(*) n from store_tag t
    where t.store_id = ? and t.parent_id = 0 and t.product_count > 0 and not exists (
      select 1 from product_tag_link l where l.store_id = t.store_id and l.tag_id = t.tag_id
    )
  `).get(store.store_id).n
  report.push({ ...store, tags, roots, links: links.n, linkedSpus: links.spus, linkedTags: links.tags, unlinkedSpus: unlinked, orphanLinks, emptyRoots })
}
console.log(JSON.stringify(report, null, 2))
