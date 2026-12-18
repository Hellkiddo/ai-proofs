// Runs the MCP server against a temporary copy of a demo shop and talks to it like Claude would.
//   BOUNI_TEST_DB=path/to/demo.db node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const shop = require('../src/shop');
const { makeServer } = require('../src/server');

const SOURCE = process.env.BOUNI_TEST_DB;
if (!SOURCE) throw new Error('Set BOUNI_TEST_DB to a demo shop database. It is copied first; the original is never opened.');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bouni-mcp-'));
const file = path.join(dir, 'shop.db');
for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(SOURCE + ext)) fs.copyFileSync(SOURCE + ext, file + ext);
const before = fs.readFileSync(file);

let client, db;
test.before(async () => {
  db = shop.openShop(file);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await makeServer(db).connect(a);
  client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
});
test.after(async () => { await client.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { error: r.isError, data: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

test('every tool is listed and marked read-only', async () => {
  const { tools } = await client.listTools();
  assert.deepStrictEqual(tools.map((t) => t.name).sort(), ['get_order', 'list_orders', 'low_stock', 'returns_report', 'shop_summary', 'top_products']);
  for (const t of tools) assert.strictEqual(t.annotations.readOnlyHint, true, t.name);
});

test('summary adds up', async () => {
  const { data } = await call('shop_summary', { days: 30 });
  const sum = Object.values(data.by_status).reduce((a, b) => a + b, 0);
  assert.strictEqual(sum, data.orders);
  assert.ok(data.orders > 0, 'the demo has orders in the last 30 days');
  assert.ok(data.gross_margin <= data.delivered_sales);
});

test('orders show the first name and hide the full phone and address', async () => {
  const { data } = await call('list_orders', { days: 30, limit: 10 });
  assert.ok(data.length > 0 && data.length <= 10);
  const raw = db.prepare('SELECT * FROM orders WHERE id = ?').get(data[0].id);
  const text = JSON.stringify(data);
  assert.ok(!text.includes(raw.phone), 'full phone number leaked');
  assert.ok(!text.includes(raw.address), 'full address leaked');
  assert.match(data[0].phone_last3, /^•••\d{3}$/);
  for (let i = 1; i < data.length; i++) assert.ok(data[i - 1].id > data[i].id, 'newest first');
});

test('status filter and a wrong status', async () => {
  const { data } = await call('list_orders', { status: 'pending', days: 365 });
  assert.ok(data.every((o) => o.status === 'pending'));
  const bad = await client.callTool({ name: 'list_orders', arguments: { status: 'lost' } });
  assert.strictEqual(bad.isError, true);
});

test('one order, and one that does not exist', async () => {
  const last = db.prepare('SELECT id FROM orders ORDER BY id DESC LIMIT 1').get().id;
  assert.strictEqual((await call('get_order', { id: last })).data.id, last);
  assert.deepStrictEqual((await call('get_order', { id: 999999 })).data, { found: false, id: 999999 });
});

test('best sellers, low stock and returns', async () => {
  const top = (await call('top_products', { days: 60, limit: 3 })).data;
  assert.ok(top.length > 0 && top.length <= 3);
  for (let i = 1; i < top.length; i++) assert.ok(top[i - 1].units >= top[i].units);
  const low = (await call('low_stock', { below: 1000 })).data;
  for (let i = 1; i < low.length; i++) assert.ok(low[i - 1].stock <= low[i].stock);
  const ret = (await call('returns_report', { days: 60 })).data;
  assert.ok(ret.returned <= ret.finished);
});

test('the database cannot be changed through this server', () => {
  assert.throws(() => db.exec("UPDATE orders SET status = 'delivered'"), /readonly|read-only/i);
  assert.ok(fs.readFileSync(file).equals(before), 'the database file changed');
});
