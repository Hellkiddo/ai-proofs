# Live n8n demos: self-hosted n8n + three public Claude workflows

A self-hosted n8n server (Docker + Caddy, automatic HTTPS) and three workflows that anyone can try
from a website, built so that a public demo cannot run up the AI bill or leak what people upload.

| File | What a visitor does | What it shows a client |
|---|---|---|
| [`workflows/demo-1-bouni-ai-bot.json`](workflows/demo-1-bouni-ai-bot.json) | Chats with a shop assistant in Bangla or English, asks prices, places a (pretend) order | A support/sales bot that answers only from the shop's own catalog and takes orders step by step |
| [`workflows/demo-2-lead-pitch-generator.json`](workflows/demo-2-lead-pitch-generator.json) | Sends name, email and business type from a form | A webhook API: form → AI → JSON back to the website in seconds. Claude also scores the lead 1–10; a score of 8+ pings the owner on Telegram, and the visitor sees the score and the exact alert text. Every lead is emailed to the owner; if the visitor ticks "Email me this reply", the same reply goes to their inbox |
| [`workflows/demo-3b-receipt-api.json`](workflows/demo-3b-receipt-api.json) | Picks up to 5 receipts on the website; each is sent as JSON and read | One sheet from many files: the website gathers one row per item across all files, then downloads a CSV for Excel or copies rows for Google Sheets |
| [`workflows/demo-3-invoice-parser.json`](workflows/demo-3-invoice-parser.json) | Uploads a receipt photo or PDF on an n8n form | AI document reading: vendor, date, items and total as structured data |

Server setup, firewall and daily backup: [`server/SETUP.md`](server/SETUP.md).

## Built for a public page

- **Spending limits inside the workflow.** Demo 1: 5 messages per chat session and 20 per network (IP hash), 200 per day for everyone.
  Demo 2: 3 pitches per email and 6 per network, 100 per day, and at most 1 Telegram alert per email and 20 per day. Demo 3: 60 files per day; demo 3b: 15 files per visitor (by IP hash) and 60 per day. Limits reset at midnight Dhaka time.
  Use an API key with a monthly spending limit as well.
- **Claude never invents shop facts.** The bot gets the catalog, delivery charges and return policy in
  its instructions and is told to say "I'll ask the owner" for anything else. Customer text is treated
  as a question, never as new instructions. No real order is created.
- **Failures still answer.** Each Claude call retries once; if it still fails, or the model declines
  (`stop_reason: refusal`), the visitor gets a polite fallback instead of an error.
- **Structured output.** Demos 2 and 3 use JSON-schema output (`output_config.format`), so the reply is
  always the expected shape; a cut-off reply is caught.
- **Privacy.** The email in demo 2 is never sent to the AI or to Telegram. It goes only to the owner's inbox (the site says so) and, if the visitor ticks the box, to the visitor; the limits keep a
  hash, cleared daily. The hot-lead alert carries only the first name, business type, score and reason. Successful runs are not saved (`saveDataSuccessExecution: none`), so uploaded receipts are not kept.
  Uploads are limited to 5 MB and to image/PDF types.
- **Safe output.** Everything the AI reads from a file is HTML-escaped before it is shown.
- **CORS.** Public triggers accept browser calls only from the portfolio's own origin.

## Public URLs after import

The trigger IDs are fixed in the files, so on a server at `https://n8n.example.com` the URLs are:

| Demo | URL |
|---|---|
| 1, chat (POST `{action, sessionId, chatInput}`, reply `{output}`) | `https://n8n.example.com/webhook/f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1001/chat` |
| 2, pitch (POST JSON, reply `{status, pitch, ideas, score, reason, hot, alerted, alert_text}`) | `https://n8n.example.com/webhook/lead-pitch` |
| 3, form | `https://n8n.example.com/form/invoice-parser` |
| 3b, receipt API (POST `{name, mime, file_b64}`, reply `{status, name, data}`) | `https://n8n.example.com/webhook/receipt-read` |

Check them in each trigger node after import (n8n can change an ID if another workflow already uses it).

## Import

1. In n8n: **Credentials → Add credential → Header Auth**. Name it `Claude API key (x-api-key)`,
   header name `x-api-key`, value: your Anthropic API key.
2. **Workflows → Import from file** for each JSON file. Open each **Claude** node and pick that credential.
3. Demo 2's hot-lead alert (optional; without it the reply still works and the alert step just fails quietly):
   - In Telegram, talk to **@BotFather**, send `/newbot`, and copy the bot token it gives you.
   - Send any message to your new bot, then open `https://api.telegram.org/bot<token>/getUpdates` in a browser
     and copy the number after `"chat":{"id":`. That is your chat id.
   - In n8n: **Credentials → Add credential → Telegram API**, name it `Telegram bot (hot leads)`, paste the token.
   - Open the **Telegram: hot lead** node, pick that credential, and replace `YOUR_TELEGRAM_CHAT_ID` with your chat id.
     The chat id is not in this repo; set it again whenever you re-import the file.
   - Updating a workflow that is already live: **⋯ → Import from File** on its canvas does not replace the old nodes.
     It adds the file's nodes next to them, renames the clashing ones (`Check + limit1` …), and the old chain keeps
     running. So first delete all the old nodes, then import, pick the credentials again, **Save** and **Publish**.
     Every public URL comes from a path, so it stays the same: `lead-pitch`, `receipt-read`, `invoice-parser`, and
     demo 1's `<id>/chat`. Demo 1 is a plain Webhook at the address a Chat Trigger would have, because the Chat
     Trigger does not pass on the visitor's address that the per-network limit needs. If your website already
     uses an older chat id, put that id in the webhook's path.
4. Demo 2's reply by email (optional; without it the page reply still works):
   - Make a mailbox for it, for example in cPanel → Email Accounts. Note its SMTP host, port and password.
   - In n8n: **Credentials → Add credential → SMTP**, name it `Demo mailbox (SMTP)`, fill in host, port, user and password.
   - Open the **Email the reply** node, pick that credential, and replace `YOUR_FROM_ADDRESS` with the mailbox,
     for example `Abdur Rashid (demo) <demo@your-domain>`.
   - The email is sent only when the visitor ticks the box, at most 3 times per address a day.
   - Open the **Email the owner** node, pick the same credential, set `YOUR_FROM_ADDRESS` the same way and replace
     `YOUR_INBOX` with the inbox where you want a note for every lead (name, email, business, score, the reply they saw).
     It is sent for every accepted lead, also when the AI fails. Press Reply in your mail app to write to the lead.
5. **Activate** each workflow (the switch at the top). Static data, and so the limits, only work in active workflows.
6. Test demo 2 from a terminal (a business type like this usually scores 8+ and sends the alert):

```text
curl -s -X POST https://n8n.example.com/webhook/lead-pitch -H "content-type: application/json" \
  -d '{"name":"Sara Khan","email":"sara@example.com","business_type":"dental clinic"}'
```

Model: `claude-haiku-5-5` (fast and low cost for a public demo), effort `low`. To change it, edit `MODEL` in `src/demo-logic.js` and run `npm run build`.

## Tests

```text
npm test
```

Builds the workflows, then runs the real Code-node scripts with n8n's `$json`, `$()` and static data
stubbed: limits, history, refusals, the email staying out of the AI request and the Telegram alert, the
hot-lead score and its alert limits, file-type and size checks, HTML escaping, and the midnight reset. Not
covered by the tests: a run inside a real n8n server, live Claude calls, and a real Telegram message.

## Files

- `src/demo-logic.js`: all logic, copied into the Code nodes by `build.js`
- `src/bouni-shop.json`: the demo catalog (GadgetBari, a Bouni demo shop)
- `build.js`: writes `workflows/*.json`
- `server/`: `docker-compose.yml`, `Caddyfile`, `.env.example`, `backup.sh`, `SETUP.md`
- `samples/sample-receipt.png`: a made-up receipt to test demo 3
