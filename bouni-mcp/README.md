# Bouni MCP server: ask Claude about your shop

A small [Model Context Protocol](https://modelcontextprotocol.io) server that connects Claude to a
[Bouni](https://bouni.abdur-rashid.com/) online shop. The shop owner asks in plain words and Claude
looks the answer up in the shop's own database:

> "How many orders are still pending, and what should I do first today?"
> "Which products are almost out of stock?"
> "Is my return rate worse outside Dhaka?"

## Safe by design

- **Read-only.** The database is opened read-only. No tool can change an order, a product or a setting,
  and a test proves an `UPDATE` fails.
- **Personal data kept small.** Answers show the customer's first name, the area and the last 3 phone
  digits. The full phone number and address never leave the shop.
- **Checked input.** Every tool argument is validated (number ranges, allowed statuses) before a query runs.
- **No raw SQL from the model.** Claude can only call the six tools below.

## Tools

| Tool | What it answers |
|---|---|
| `shop_summary` | Orders by status, delivered sales, gross margin, return rate, average order (last N days) |
| `list_orders` | Recent orders, newest first, optionally one status |
| `get_order` | One order by number |
| `low_stock` | Active products below a stock level |
| `top_products` | Best sellers by units (cancelled orders not counted) |
| `returns_report` | Return rate, reasons, and inside vs outside Dhaka |

There is also a `daily_brief` prompt: a short morning report built from these tools.

## Run it

Needs Node.js 22.13 or newer.

```bash
npm install
npm test          # BOUNI_TEST_DB=path/to/demo.db: tests a temporary copy, never the original
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "bouni-shop": {
      "command": "node",
      "args": ["/full/path/to/bouni-mcp/src/server.js"],
      "env": { "BOUNI_DB": "/full/path/to/shop.db" }
    }
  }
}
```

Claude Code:

```bash
claude mcp add bouni-shop -e BOUNI_DB=/full/path/to/shop.db -- node /full/path/to/bouni-mcp/src/server.js
```

## Tests

`npm test` starts the server in memory, connects a real MCP client to it and checks:

- all six tools are listed and marked read-only
- the summary's status counts add up to the order total
- order lists never contain the full phone number or address
- wrong input (an unknown status) returns an error instead of running
- the database file is byte-for-byte the same after the tests

---

Built by [Abdur Rashid](https://abdur-rashid.com/). I build MCP servers and Claude agents that connect
to real business systems: databases, CRMs, sheets and internal tools.
