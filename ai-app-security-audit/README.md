# Security audit of an AI-built app

AI coding tools build working apps fast. They also, very often, ship them with the database open,
secret keys in the browser and no check on who may read what.

This repository is a complete sample audit:

- `src/vulnerable.js`: "InvoiceFlow", a small invoicing API written the way AI tools often write it
- [`AUDIT-REPORT.md`](AUDIT-REPORT.md): 10 problems, how bad each one is, and how it was fixed
- `src/fixed.js`: the same app after the fixes
- `test/attacks.test.js`: a working attack for every problem, run against both versions

```bash
npm install
npm test
```

Every attack succeeds on the vulnerable version and fails on the fixed one, while normal use keeps
working. That is the standard I hold real fixes to: proof that the hole was real, and proof that it is closed.

> `src/vulnerable.js` is insecure on purpose. Run it only on your own computer (`npm run start:vulnerable`
> listens on 127.0.0.1 only) and never deploy it.

## Is your app built with Lovable, Bolt, Cursor or Claude Code?

I review it, fix what I find and hand you a report like this one, with a test for every fix.
[abdur-rashid.com](https://abdur-rashid.com/)
