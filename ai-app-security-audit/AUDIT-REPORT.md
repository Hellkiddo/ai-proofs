# Security audit: InvoiceFlow (sample AI-built app)

**Scope:** the InvoiceFlow API and its invoice page (`src/vulnerable.js`).
**Method:** code review plus a working attack for every finding (`test/attacks.test.js`).
**Result:** 10 problems, 5 of them critical. All 10 are fixed in `src/fixed.js`, and the same attacks now fail.

InvoiceFlow is a made-up app, written the way AI coding tools often write a first version. The problems
below are the ones that show up again and again in real apps built with Lovable, Bolt, Cursor or Claude
Code when nobody reviews the code before launch.

## Summary

| # | Problem | Severity | What an attacker gets |
|---|---|---|---|
| V5 | Any user can open any invoice by number (IDOR) | 🔴 Critical | Every customer's invoices |
| V6 | SQL injection in the search box | 🔴 Critical | The whole database |
| V7 | Admin API has no role check | 🔴 Critical | All users and their password hashes |
| V4 | Session token is the user id in base64 | 🔴 Critical | Log in as anyone, including the admin |
| V8 | Profile update accepts any column | 🔴 Critical | Make yourself admin, change your plan for free |
| V1 | Secret payment key sent to the browser | 🟠 High | Charges and refunds on the payment account |
| V2 | Passwords stored as unsalted MD5 | 🟠 High | Leaked hashes crack in seconds |
| V9 | Invoice note shown as HTML (stored XSS) | 🟠 High | Scripts run in other users' browsers |
| V3 | No limit on login attempts | 🟡 Medium | Password guessing at full speed |
| V10 | Stack traces in errors, `*` CORS, no security headers | 🟡 Medium | A map of the code; other sites can call the API |

## Findings

### V5 · Any user can open any invoice 🔴
`GET /api/invoices/:id` looks up the invoice by number only. Alice, logged in, asks for invoice 3 and gets
Bob's confidential retainer.
**Fix [F5]:** every invoice query also checks `user_id = <logged-in user>`. A wrong number now gives 404,
so the attacker can't even tell whether the invoice exists.

### V6 · SQL injection in search 🔴
The search text is pasted into the SQL string. Searching for `%' OR 1=1 --` returns every user's invoices.
**Fix [F6]:** placeholders (`?`) for every value. The text is now only ever data, never SQL.

### V7 · Admin API with no role check 🔴
The admin page is hidden in the menu, but `GET /api/admin/users` only checks that someone is logged in.
Any user gets the full user table, password hashes included.
**Fix [F7]:** the server checks `role = 'admin'` and returns 403 otherwise. The password column is never selected.

### V4 · Forgeable session token 🔴
The login token is `base64(user id)`. Anyone can write `Mw==` ("3") and become the admin.
**Fix [F4]:** 32 random bytes per login, stored on the server, expiring after 8 hours.

### V8 · Mass assignment on the profile 🔴
`PATCH /api/me` writes every field it receives. Sending `{"role":"admin","plan":"enterprise"}` works.
**Fix [F8]:** only `name` can be changed, and it is checked and trimmed.

### V1 · Secret key in the browser 🟠
`/config.js` ships `sk_live_...` to every visitor. Anyone can read it in the page source.
**Fix [F1]:** the browser only gets the public key. The secret lives in a server environment variable.
**In a real audit:** rotate the leaked key right away, because it is already public.

### V2 · Unsalted MD5 passwords 🟠
MD5 is built for speed, so a graphics card tries billions of guesses a second, and the same password always
gives the same hash. Combined with V7, the hashes are one request away.
**Fix [F2]:** scrypt with a random salt per password (built into Node.js), compared in constant time.

### V9 · Stored XSS in the invoice page 🟠
A note of `<script>…</script>` is written into the page as it is and runs for whoever opens the invoice.
**Fix [F9]:** everything is HTML-escaped, and a Content-Security-Policy header blocks inline scripts as a second wall.

### V3 · Unlimited login attempts 🟡
**Fix [F3]:** 5 wrong passwords for the same email and address lock it for 15 minutes (429).

### V10 · Error details, CORS and headers 🟡
Errors return the stack trace and SQL text. `Access-Control-Allow-Origin: *` lets any website call the API.
**Fix [F10]:** errors are logged on the server and the client gets a plain message; no wildcard CORS;
`nosniff`, `X-Frame-Options`, `Referrer-Policy` and a CSP are set; the `X-Powered-By` header is removed.

## Proof

```
npm install
npm test
```

The test suite runs every attack against both versions. The vulnerable app must fall to all of them (so the
problems are real), and the fixed app must stop all of them while honest use still works:

```
▶ vulnerable app   9 attacks, all succeed
▶ fixed app        9 attacks, all blocked · normal use still works
ℹ pass 21  fail 0
```

## Beyond this sample

A real audit also covers what this small app doesn't have: database rules on Supabase or Firebase
(row-level security), file uploads, password reset, payment webhooks, dependencies with known holes,
server and SSL setup, and backups.
