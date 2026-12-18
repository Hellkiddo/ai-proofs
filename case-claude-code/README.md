# Case study: from a code snapshot to a live SaaS in 9 days, with Claude Code

**Project:** [Bouni](https://bouni.abdur-rashid.com/), online shops with cash on delivery for small sellers in Bangladesh
**Role:** everything: product, code, security review, deployment, operations
**Tools:** Claude Code (Claude Opus) for most of the coding; me for the decisions, the review and the server
**Time:** 9 December to 17 December 2026, 37 commits

This is the kind of work I now do for clients who have an app that "almost works": find what is broken,
fix it with tests, and put it on a server that stays up.

## Where it started

A single-shop Express + SQLite store with no tests, no deploy setup and Banglish text. The goal: many
shops on one small server, an admin a shop owner can use on a phone, and an AI sales assistant on the
website and in Messenger.

## How I work with Claude Code

1. **Rules first.** A short owner's rulebook the AI must follow on every task: never touch the live
   database, test on temporary copies, ask before every commit and push, no secrets in the repository,
   report failing tests plainly, never weaken a test to make it pass.
2. **Tests before claims.** Every change ships with tests. The suite grew from 0 to **264 tests**
   (263 pass, 1 skipped on Windows only).
3. **An audit pass, not just features.** After the features, a separate review round looked for bugs
   the way an attacker or an unlucky customer would find them.
4. **Server work stays with a person.** Claude writes the deploy guide and the commands; I run them on
   the server and check the result. Nothing touches production on its own.

## What the audit found and fixed

From two commits, *Release candidate: security hardening* and *Fix stock, payment, chatbot and
default-setting bugs from the audit*:

| Found | Fixed |
|---|---|
| Stock could go negative when one cart had the same product in two sizes or a combo | Stock checked across all cart lines; order and stock saved in one transaction; deleting an open order returns its stock |
| A courier status sync could overwrite a status staff had just changed | Sync only moves a status forward from what it last saw |
| CSV export could carry spreadsheet formulas (CSV injection) | Cells that start a formula are escaped |
| New shops had a default admin password | No default password on live shops; owner reset command |
| Unlimited login attempts | Limits per account and per address; other devices are logged out on a password change |
| Chatbot could show an order to anyone who guessed its number | Order lookup needs the order number and the phone number |
| Orders could be submitted twice by a double tap | Duplicate orders, messages and parcels are blocked |
| App reachable directly on its port | App listens on 127.0.0.1 behind Nginx, HTTPS required, security headers |
| AI costs had no ceiling | Monthly and daily AI limits per shop, with alerts |

## Deployment

- Oracle Cloud ARM server (Always Free tier), Nginx in front, PM2 keeping each shop running, HTTPS certificates
- A health check and a database integrity check on cron
- Daily backups of every shop, copied off the server
- A written update procedure: save the current state, back up, pull, test, restart the demo shops first,
  then client shops one by one, and stop if any check fails. Rollback steps included.

## Where it is now

- Live: the landing page, five demo shops with a working AI chatbot, and a test client shop
- Honest note: no paying customers yet. The numbers above are about the code, not about sales.

## What a client gets from this

If your app was built fast, with or without AI, I can do the same for it:

- a written list of what is broken and how badly, with a test that proves each problem
- the fixes, each with a test
- deployment on your own server, with backups, health checks and a written update and rollback guide

[abdur-rashid.com](https://abdur-rashid.com/) · see also the [sample security audit](../ai-app-security-audit/)
