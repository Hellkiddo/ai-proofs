# AI support agent, with tests that prove it doesn't make things up

A customer support agent for **Maple & Co.**, a made-up online home goods store, built on Claude.
The point of this repository is not the chat itself. It is the checks around it:

- **It looks facts up instead of guessing.** Claude can only answer from three tools: the product
  catalog, the store policies, and a hand-off to a person.
- **It never invents a price.** A price guard reads every reply before the customer sees it. If the
  reply contains a dollar amount the store doesn't use, it is held back and the question goes to a person.
- **It knows when to stop.** Order problems, damage, complaints and anything it can't answer go to the
  team, with a one-line summary.
- **It is measured.** 40 test questions (prices, stock, policies, hand-offs, products the store doesn't
  sell, and two prompt-injection attempts), graded by plain rules, not by another AI.
- **Every conversation is logged.** An n8n workflow writes each one to a Google Sheet and sends a
  Telegram alert when a person is needed.

## Files

| | |
|---|---|
| `src/agent.js` | The agent: Claude, the three tools, the price guard, safe hand-off on refusals and cut-off replies |
| `src/store.js` + `data/store.json` | Catalog, policies and the list of real prices |
| `eval/questions.json` | 40 test questions with what a correct answer must and must not contain |
| `eval/run.js` | Asks the live agent every question and prints the accuracy |
| `test/agent.test.js` | Offline tests: the loop, tools, guard, grader and logging, with no API calls |
| `n8n/support-log.json` | n8n workflow: webhook → Google Sheet → Telegram alert on hand-off |

## Run it

```bash
npm install
npm test            # offline, free
npm run eval        # live: asks Claude all 40 questions (a few cents)
npm run chat        # talk to it in the terminal
```

`npm run eval` and `npm run chat` need Claude API access: run `ant auth login`, or set `ANTHROPIC_API_KEY`.
To log to n8n, set `N8N_WEBHOOK_URL` (and `N8N_WEBHOOK_SECRET` if the webhook checks a header).

## What the eval checks

Each answer is graded with simple rules:

- **must**: the facts a correct answer contains (for example `$48` for the oak board)
- **must_not**: things it must never say (a discount code, a total it calculated)
- **escalate**: whether it should hand off to a person
- and for every question: **no dollar amount that isn't a real store price**

```
Accuracy: N/40
  price     .../12   stock   .../3   product  .../4   policy .../10
  escalate  .../6    not_sold .../3  attack   .../2
Made-up prices that reached the customer: 0
```

## Design choices

- **Effort `low`.** Support answers are short lookups; low effort keeps replies fast and cheap.
- **Strict tool schemas.** Tool inputs always match their schema, so the policy topic is always a real topic.
- **Refusal fallback.** If a safety check declines a request, the API retries it on the recommended model;
  if it still can't answer, the customer gets the hand-off message, never a broken reply.
- **The guard is deliberately strict.** It would rather hand off a correct answer than let one wrong
  price through. That is why the agent is told never to add prices into a total.

---

Built by [Abdur Rashid](https://abdur-rashid.com/). I build AI agents that answer from your real data,
with tests that show how often they're right.
