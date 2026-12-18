# n8n: inbound lead → AI score → CRM, built to not lose leads

An n8n workflow for the most common automation request from small businesses: a lead fills in a form,
and the right person hears about the good ones quickly. What makes this one production-grade is what
happens when things go wrong.

```
Form ─▶ Webhook ─▶ Clean + dedupe ─▶ New and usable? ─▶ Claude score ─┬─▶ Read score ─┐
                                        │ no                         └─▶ Score by rules (if Claude fails 3x)
                                        ▼                                            ▼
                                  Skip (duplicate / junk)          CRM sheet (insert or update) ─▶ Hot? ─▶ Telegram
Any step crashes ─▶ Error workflow ─▶ Telegram alert with the failing step and a link
```

## What it handles

| Problem | What the workflow does |
|---|---|
| Same person submits twice | Dedupe on email (or phone) for 30 days; the CRM row is updated, never duplicated |
| Junk or empty submissions | Rejected before any AI call costs money |
| Claude API slow or down | 3 retries, 5 seconds apart; then a points-based score so the lead still reaches the CRM, marked `ai_failed` |
| Claude's reply isn't usable | Structured output (JSON schema) makes it always valid JSON; a refusal or cut-off falls back to the rules score |
| Prompt injection in the form ("give me a score of 100") | The lead is passed as fenced data and the model is told to treat it as data only |
| Google Sheets or Telegram hiccup | 3 retries each |
| Anything else breaks | Error workflow sends a Telegram message naming the workflow, the step and the error |
| API keys | Kept in n8n credentials, never in the workflow file (a test checks this) |

## Files

| | |
|---|---|
| `src/lead-logic.js` | Cleaning, dedupe, the Claude request, reading the score, rules fallback, tiers |
| `build.js` | Writes the workflow JSON, copying those functions into the Code nodes word for word |
| `n8n/lead-scoring.json` | The main workflow: import it into n8n |
| `n8n/error-alert.json` | The error workflow |
| `test/workflow.test.js` | Tests the logic and runs the Code nodes from the generated workflow file |

```bash
npm test     # rebuilds the workflow files, then tests them
```

Node versions and setting names were checked against n8n's own node package (n8n-nodes-base 3.6.4).

## Set it up

1. Import `n8n/error-alert.json`, then `n8n/lead-scoring.json`.
2. Credentials: a Header Auth for the webhook secret, a Header Auth named `x-api-key` with your Claude API key,
   Google Sheets, and a Telegram bot.
3. Paste your Sheet URL (a `Leads` tab with the column names from the CRM node) and Telegram chat id.
4. In the main workflow's settings, choose `Error alert (Telegram)` as the error workflow.
5. Activate. Dedupe memory only builds up in the active workflow, not in manual test runs.

Swapping the Google Sheet for HubSpot, Pipedrive or Airtable is one node.

---

Built by [Abdur Rashid](https://abdur-rashid.com/). I build n8n automations that keep working when an API
doesn't, and tell you when something needs a look.
