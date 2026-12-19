# AI demos you can check yourself

**I connect Claude to your real business systems, safely.** MCP servers, AI agents with tests, n8n
automations and security fixes for AI-built apps.

Every folder has its code, its tests and a short README. Sample or demo data only: no real customer data.

| Folder | What it shows | Tests |
|---|---|---|
| [`bouni-mcp`](bouni-mcp) | MCP server: Claude answers questions from a real shop database, read-only, with customer data kept small | 7 |
| [`ai-app-security-audit`](ai-app-security-audit) | An app written the way AI tools often write it, a 10-finding audit report, the fixes, and an attack per finding | 21 |
| [`ai-support-agent`](ai-support-agent) | Support agent with a price guard, a 40-question graded test set, and n8n logging to Google Sheets + Telegram | 10 offline + 40 live |
| [`n8n-lead-scoring`](n8n-lead-scoring) | n8n: lead → dedupe → Claude score → CRM → Telegram, with retries, a rules fallback and an error workflow | 8 |
| [`n8n-live`](n8n-live) | Self-hosted n8n (Docker + Caddy HTTPS, daily backup) and 3 public Claude demos: shop chat bot, lead → pitch webhook, receipt reader, with per-visitor and daily limits | 12 |
| [`n8n-shop-automations`](n8n-shop-automations) | n8n for shops: COD order confirmation, abandoned cart SMS, nightly sales report, review request, appointment reminders. Test mode, night-time hold, per-phone limits | 16 |
| [`case-claude-code`](case-claude-code) | Case study: a code snapshot to a live SaaS in 9 days with Claude Code | — |

```bash
cd <folder> && npm install && npm test
```

Node.js 22.13 or newer.

Built by [Abdur Rashid](https://abdur-rashid.com/work/ai-demos/) · contact@abdur-rashid.com
