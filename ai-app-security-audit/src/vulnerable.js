// "InvoiceFlow" as an AI tool often writes it: it works, and it is wide open.
// DO NOT DEPLOY. Each problem is marked [V1]..[V10] and explained in AUDIT-REPORT.md.
const express = require('express');
const crypto = require('crypto');
const { seed } = require('./seed');

function createApp() {
  const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
  const db = seed(md5); // [V2] fast, unsalted MD5 password hashes
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); }); // [V10] any site may call the API, no security headers

  // [V1] a secret key shipped to every browser
  app.get('/config.js', (req, res) => res.type('js').send("window.PAYMENT_SECRET_KEY = 'sk_live_DEMO_NOT_A_REAL_KEY_123';"));

  // [V3] no limit on login attempts
  app.post('/api/login', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(req.body.email);
    if (!u || u.password !== md5(req.body.password || '')) return res.status(401).json({ error: 'wrong email or password' });
    res.json({ token: Buffer.from(String(u.id)).toString('base64') }); // [V4] the token is just the user id
  });
  const me = (req) => {
    const t = (req.get('authorization') || '').replace('Bearer ', '');
    const id = Number(Buffer.from(t, 'base64').toString());
    return id ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : null;
  };
  const auth = (req, res, next) => ((req.user = me(req)) ? next() : res.status(401).json({ error: 'log in first' }));

  // [V6] search text pasted into SQL
  app.get('/api/invoices', auth, (req, res, next) => {
    try {
      const q = req.query.search || '';
      res.json(db.prepare(`SELECT * FROM invoices WHERE user_id = ${req.user.id} AND client LIKE '%${q}%'`).all());
    } catch (e) { next(e); }
  });
  // [V5] any logged-in user can open any invoice by number
  app.get('/api/invoices/:id', auth, (req, res) => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
    inv ? res.json(inv) : res.status(404).json({ error: 'not found' });
  });
  app.post('/api/invoices', auth, (req, res) => {
    const r = db.prepare('INSERT INTO invoices (user_id, client, amount, note) VALUES (?, ?, ?, ?)').run(req.user.id, req.body.client, req.body.amount, req.body.note);
    res.json({ id: Number(r.lastInsertRowid) });
  });
  // [V9] the note goes into the page as HTML
  app.get('/invoices/:id/view', auth, (req, res) => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!inv) return res.status(404).send('not found');
    res.send(`<h1>Invoice for ${inv.client}</h1><p>${inv.note}</p><p>Amount: ${inv.amount}</p>`);
  });
  // [V8] the client can send any column, including role and plan
  app.patch('/api/me', auth, (req, res) => {
    for (const [k, v] of Object.entries(req.body)) db.prepare(`UPDATE users SET ${k} = ? WHERE id = ?`).run(v, req.user.id);
    res.json(db.prepare('SELECT id, email, name, role, plan FROM users WHERE id = ?').get(req.user.id));
  });
  // [V7] admin data with no role check: the page "hides" the link, the API does not check
  app.get('/api/admin/users', auth, (req, res) => res.json(db.prepare('SELECT * FROM users').all()));

  // [V10] stack traces and SQL in error replies
  app.use((err, req, res, next) => res.status(500).json({ error: err.message, stack: err.stack }));
  return app;
}

module.exports = { createApp };
