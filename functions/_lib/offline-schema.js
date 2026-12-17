import { runOnce } from './ready-once.js';
const ready=new WeakSet();
export async function ensureOffline(db){
  return runOnce(ready,db,async()=>{
    await db.prepare(`CREATE TABLE IF NOT EXISTS offline_orders(
      project_no TEXT NOT NULL PRIMARY KEY REFERENCES client_projects(project_no),
      client_id INTEGER NOT NULL REFERENCES clients(id),
      order_no TEXT NOT NULL UNIQUE,
      record_json TEXT NOT NULL CHECK(json_valid(record_json)),
      imported_at TEXT NOT NULL, imported_by TEXT NOT NULL
    )`).run();
    // Display-only derivatives. The original order, prices and evidence remain immutable.
    await db.prepare(`CREATE TABLE IF NOT EXISTS offline_artwork(
      project_no TEXT NOT NULL PRIMARY KEY REFERENCES offline_orders(project_no),
      client_id INTEGER NOT NULL REFERENCES clients(id),
      design_id TEXT NOT NULL,
      data_json TEXT NOT NULL CHECK(json_valid(data_json)),
      published_at TEXT NOT NULL, published_by TEXT NOT NULL
    )`).run();
  });
}
