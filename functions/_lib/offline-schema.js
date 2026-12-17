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
  });
}
