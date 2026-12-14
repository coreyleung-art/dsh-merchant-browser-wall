import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync('C:/Users/YOUR_USERNAME/.dsh/profiles/desktop/merchant-browser-wall/model-telemetry.db')
db.exec("DELETE FROM model_usage WHERE model_id = 'smoke-test'")
db.exec("DELETE FROM model_registry WHERE id = 'smoke-test'")
console.log('smoke-test removed')
db.close()
