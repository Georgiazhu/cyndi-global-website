// Test helper: many copies of one order row, inserted by SQL (a made-up load for the list and total tests).
// cloneOrders(sqlite, baseOrderNo, count, (i) => ({ order_no, ...columns to change })) -> the new order numbers.
export function cloneOrders(sqlite, baseNo, count, change) {
  const base = { ...sqlite.prepare('SELECT * FROM orders WHERE order_no = ?').get(baseNo) };
  const cols = Object.keys(base).filter((c) => c !== 'id');
  const insert = sqlite.prepare(`INSERT INTO orders (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
  const made = [];
  sqlite.exec('BEGIN');
  try {
    for (let i = 0; i < count; i++) {
      const row = { ...base, ...change(i) };
      insert.run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
      made.push(row.order_no);
    }
    sqlite.exec('COMMIT');
  } catch (e) { sqlite.exec('ROLLBACK'); throw e; }
  return made;
}
export const orderNoOf = (i, prefix = 'ORD-26-9') => `${prefix}${String(i + 1).padStart(5, '0')}-01`;
