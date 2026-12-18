// Read-only questions about one Bouni shop database.
// Opens the file read-only, so nothing here can change an order, a product or a setting.
// Customer privacy: answers carry the first name, the area and the last 3 digits of the phone only.
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');

const STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'returned', 'cancelled'];

function openShop(file) {
  if (!file) throw new Error('Set BOUNI_DB to the path of a shop database.');
  if (!fs.existsSync(file)) throw new Error('No database at ' + file);
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000'); // the shop may be writing at the same moment
  const has = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has('orders') || !has('products')) { db.close(); throw new Error('This is not a Bouni shop database.'); }
  return db;
}

const clampDays = (d) => Math.min(365, Math.max(1, Math.round(Number(d) || 7)));
const since = (days) => `date(created_at) >= date('now', 'localtime', '-${clampDays(days) - 1} days')`;
const items = (o) => { try { return JSON.parse(o.items) || []; } catch { return []; } };
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const maskPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 3 ? '•••' + d.slice(-3) : ''; };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

function publicOrder(o) {
  return {
    id: o.id,
    date: o.created_at,
    status: o.status,
    customer: firstName(o.customer_name),
    phone_last3: maskPhone(o.phone),
    area: o.area === 'inside' ? 'Inside Dhaka' : o.area === 'outside' ? 'Outside Dhaka' : o.area,
    items: items(o).map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
    total: o.total,
    payment: o.payment_method,
    source: o.source || 'web',
  };
}

/** Orders, sales, gross margin and returns for the last `days` days. */
function summary(db, days) {
  const rows = db.prepare(`SELECT * FROM orders WHERE ${since(days)}`).all();
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let sales = 0, cost = 0, missingCost = 0;
  for (const o of rows) {
    byStatus[o.status] = (byStatus[o.status] || 0) + 1;
    if (o.status !== 'delivered') continue;
    for (const i of items(o)) {
      sales += (i.price || 0) * (i.qty || 0);
      if (i.cost) cost += i.cost * (i.qty || 0); else missingCost++;
    }
  }
  const finished = byStatus.delivered + byStatus.returned;
  return {
    days: clampDays(days),
    orders: rows.length,
    by_status: byStatus,
    delivered_sales: sales,
    gross_margin: sales - cost,
    gross_margin_note: 'Delivered product sales minus the product cost saved on each order. Ads, courier and other expenses are not taken off here.',
    items_without_cost: missingCost,
    return_rate_pct: pct(byStatus.returned, finished),
    average_order: rows.length ? Math.round(rows.reduce((a, o) => a + o.total, 0) / rows.length) : 0,
    currency: 'BDT',
  };
}

function listOrders(db, { status, days = 7, limit = 20 } = {}) {
  if (status && !STATUSES.includes(status)) throw new Error('status must be one of: ' + STATUSES.join(', '));
  const n = Math.min(100, Math.max(1, Math.round(Number(limit) || 20)));
  const rows = status
    ? db.prepare(`SELECT * FROM orders WHERE ${since(days)} AND status = ? ORDER BY id DESC LIMIT ?`).all(status, n)
    : db.prepare(`SELECT * FROM orders WHERE ${since(days)} ORDER BY id DESC LIMIT ?`).all(n);
  return rows.map(publicOrder);
}

function getOrder(db, id) {
  const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(Math.round(Number(id)));
  return o ? publicOrder(o) : null;
}

function lowStock(db, below = 10) {
  const n = Math.max(0, Math.round(Number(below) || 0));
  return db.prepare('SELECT id, name, code, stock, price FROM products WHERE active = 1 AND stock < ? ORDER BY stock, name').all(n)
    .map((p) => ({ ...p }));
}

/** Best sellers by units, counting every order that was not cancelled. */
function topProducts(db, days = 30, limit = 5) {
  const units = new Map();
  for (const o of db.prepare(`SELECT items FROM orders WHERE ${since(days)} AND status != 'cancelled'`).all()) {
    for (const i of items(o)) {
      const k = i.name || '#' + i.id;
      const u = units.get(k) || { name: k, code: i.code || '', units: 0, sales: 0 };
      u.units += i.qty || 0; u.sales += (i.price || 0) * (i.qty || 0);
      units.set(k, u);
    }
  }
  return [...units.values()].sort((a, b) => b.units - a.units).slice(0, Math.min(20, Math.max(1, Math.round(Number(limit) || 5))));
}

function returnsReport(db, days = 30) {
  const rows = db.prepare(`SELECT status, return_reason, area FROM orders WHERE ${since(days)} AND status IN ('delivered', 'returned')`).all();
  const returned = rows.filter((r) => r.status === 'returned');
  const reasons = {};
  for (const r of returned) { const k = r.return_reason || 'not recorded'; reasons[k] = (reasons[k] || 0) + 1; }
  const byArea = {};
  for (const r of rows) {
    const a = r.area === 'inside' ? 'Inside Dhaka' : 'Outside Dhaka';
    byArea[a] = byArea[a] || { finished: 0, returned: 0 };
    byArea[a].finished++; if (r.status === 'returned') byArea[a].returned++;
  }
  for (const a of Object.values(byArea)) a.return_rate_pct = pct(a.returned, a.finished);
  return { days: clampDays(days), finished: rows.length, returned: returned.length, return_rate_pct: pct(returned.length, rows.length), reasons, by_area: byArea };
}

module.exports = { openShop, summary, listOrders, getOrder, lowStock, topProducts, returnsReport, STATUSES, maskPhone };
