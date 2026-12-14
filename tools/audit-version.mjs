import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/discount.db')
console.log(db.prepare('SELECT version, COUNT(*) n FROM discount_activity_version GROUP BY version ORDER BY version').all())
console.log(db.prepare('SELECT COUNT(*) n FROM discount_price_observation').get())
console.log(db.prepare('SELECT COUNT(*) n FROM discount_activity_sku WHERE activity_version != (SELECT current_version FROM discount_activity WHERE id = discount_activity_sku.activity_id)').get())
