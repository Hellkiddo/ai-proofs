// MCP server: lets Claude (Desktop, Code or any MCP client) answer questions about a Bouni shop.
// Every tool only reads. Run:  BOUNI_DB=/path/to/shop.db node src/server.js
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const shop = require('./shop');

function makeServer(db) {
  const server = new McpServer({ name: 'bouni-shop', version: '1.0.0' });
  const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const reply = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
  const fail = (e) => ({ isError: true, content: [{ type: 'text', text: e.message }] });
  const tool = (name, title, description, inputSchema, fn) =>
    server.registerTool(name, { title, description, inputSchema, annotations: { title, ...ro } }, async (args) => {
      try { return reply(fn(args || {})); } catch (e) { return fail(e); }
    });

  const days = z.number().int().min(1).max(365).optional().describe('How many days back, counting today. Default 7.');

  tool('shop_summary', 'Shop summary', 'Orders by status, delivered sales, gross margin, return rate and average order value for the last N days. Money is in BDT.',
    { days }, ({ days: d }) => shop.summary(db, d));

  tool('list_orders', 'List orders', 'Recent orders, newest first. Filter by status. Customers show as first name, area and the last 3 phone digits only.',
    { status: z.enum(shop.STATUSES).optional().describe('Only orders with this status.'), days, limit: z.number().int().min(1).max(100).optional().describe('Most orders to return. Default 20.') },
    (a) => shop.listOrders(db, a));

  tool('get_order', 'Get one order', 'One order by its number: items, total, status, payment and area.',
    { id: z.number().int().positive().describe('Order number, e.g. 713') },
    ({ id }) => shop.getOrder(db, id) || { found: false, id });

  tool('low_stock', 'Low stock', 'Active products with stock below a number, lowest first.',
    { below: z.number().int().min(1).max(1000).optional().describe('Stock limit. Default 10.') },
    ({ below }) => shop.lowStock(db, below ?? 10));

  tool('top_products', 'Best sellers', 'Products by units ordered in the last N days, not counting cancelled orders.',
    { days, limit: z.number().int().min(1).max(20).optional().describe('How many products. Default 5.') },
    ({ days: d, limit }) => shop.topProducts(db, d ?? 30, limit ?? 5));

  tool('returns_report', 'Returns report', 'Returned vs delivered orders in the last N days, the reasons given, and the return rate inside and outside Dhaka.',
    { days }, ({ days: d }) => shop.returnsReport(db, d ?? 30));

  server.registerPrompt('daily_brief', { title: 'Daily shop brief', description: 'A short morning report for the shop owner.' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text:
      'Give me a short morning brief for my shop: yesterday and the last 7 days (shop_summary), orders still pending or confirmed (list_orders), anything low on stock (low_stock), and the return rate (returns_report). Point out one thing I should act on today. Keep it under 150 words.' } }],
  }));
  return server;
}

if (require.main === module) {
  let db;
  try { db = shop.openShop(process.env.BOUNI_DB); } catch (e) { console.error(e.message); process.exit(1); }
  makeServer(db).connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { makeServer };
