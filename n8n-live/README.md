# Live n8n demos: self-hosted n8n + three public Claude workflows

A self-hosted n8n server (Docker + Caddy, automatic HTTPS) and three workflows that anyone can try
from a website, built so that a public demo cannot run up the AI bill or leak what people upload.

| File | What a visitor does | What it shows a client |
|---|---|---|
| [`workflows/demo-1-bouni-ai-bot.json`](workflows/demo-1-bouni-ai-bot.json) | Chats with a shop assistant in Bangla or English, asks prices, places a (pretend) order | A support/sales bot that answers only from the shop's own catalog and takes orders step by step |
| [`workflows/demo-2-lead-pitch-generator.json`](workflows/demo-2-lead-pitch-generator.json) | Sends name, email and business type from a form | A webhook API: form → AI → JSON back to the website in seconds |
| [`workflows/demo-3-invoice-parser.json`](workflows/demo-3-invoice-parser.json) | Uploads a receipt photo or PDF on an n8n form | AI document reading: vendor, date, items and total as structured data |

Server setup, firewall and daily backup: [`server/SETUP.md`](server/SETUP.md).

## Built for a public page

- **Spending limits inside the workflow.** Demo 1: 5 messages per visitor, 200 per day for everyone.
  Demo 2: 3 pitches per email, 100 per day. Demo 3: 60 files per day. Limits reset at midnight Dhaka time.
  Use an API key with a monthly spending limit as well.
- **Claude never invents shop facts.** The bot gets the catalog, delivery charges and return policy in
  its instructions and is told to say "I'll ask the owner" for anything else. Customer text is treated
  as a question, never as new instructions. No real order is created.
- **Failures still answer.** Each Claude call retries once; if it still fails, or the model declines
  (`stop_reason: refusal`), the visitor gets a polite fallback instead of an error.
  Requests also use Anthropic's server-side fallback (`fallbacks: "default"`).
- **Structured output.** Demos 2 and 3 use JSON-schema output (`output_config.format`), so the reply is
  always the expected shape; a cut-off reply is caught.
- **Privacy.** The email in demo 2 is only checked, never sent to the AI; the limit keeps a hash, cleared
  daily. Successful runs are not saved (`saveDataSuccessExecution: none`), so uploaded receipts are not kept.
  Uploads are limited to 5 MB and to image/PDF types.
- **Safe output.** Everything the AI reads from a file is HTML-escaped before it is shown.
- **CORS.** Public triggers accept browser calls only from the portfolio's own origin.

## Public URLs after import

The trigger IDs are fixed in the files, so on a server at `https://n8n.example.com` the URLs are:

| Demo | URL |
|---|---|
| 1, chat (POST `{action, sessionId, chatInput}`, reply `{output}`) | `https://n8n.example.com/webhook/f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1001/chat` |
| 2, pitch (POST JSON, reply `{status, pitch, ideas}`) | `https://n8n.example.com/webhook/lead-pitch` |
| 3, form | `https://n8n.example.com/form/invoice-parser` |

Check them in each trigger node after import (n8n can change an ID if another workflow already uses it).

## Import

1. In n8n: **Credentials → Add credential → Header Auth**. Name it `Claude API key (x-api-key)`,
   header name `x-api-key`, value: your Anthropic API key.
2. **Workflows → Import from file** for each JSON file. Open each **Claude** node and pick that credential.
3. **Activate** each workflow (the switch at the top). Static data, and so the limits, only work in active workflows.
4. Test demo 2 from a terminal:

```text
curl -s -X POST https://n8n.example.com/webhook/lead-pitch -H "content-type: application/json" \
  -d '{"name":"Sara Khan","email":"sara@example.com","business_type":"dental clinic"}'
```

Model: `claude-opus-5-5`, effort `low`. To change it, edit `MODEL` in `src/demo-logic.js` and run `npm run build`.

## Tests

```text
npm test
```

Builds the workflows, then runs the real Code-node scripts with n8n's `$json`, `$()` and static data
stubbed: limits, history, refusals, the email staying out of the AI request, file-type and size checks,
HTML escaping, and the midnight reset. Not covered by the tests: a run inside a real n8n server and live
Claude calls.

## Files

- `src/demo-logic.js`: all logic, copied into the Code nodes by `build.js`
- `src/bouni-shop.json`: the demo catalog (GadgetBari, a Bouni demo shop)
- `build.js`: writes `workflows/*.json`
- `server/`: `docker-compose.yml`, `Caddyfile`, `.env.example`, `backup.sh`, `SETUP.md`
- `samples/sample-receipt.png`: a made-up receipt to test demo 3
