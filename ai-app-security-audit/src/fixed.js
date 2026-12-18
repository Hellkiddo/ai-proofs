// "InvoiceFlow" after the audit. Same features, same data; every fix is marked [F1]..[F10].
const express = require('express');
const crypto = require('crypto');
const { seed } = require('./seed');

// [F2] slow, salted password hashes (scrypt is built into Node)
const hash = (pw) => { const salt = crypto.randomBytes(16); return salt.toString('hex') + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); };
const verify = (pw, stored) => {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32));
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function createApp() {
  const db = seed(hash);
  const sessions = new Map(); // [F4] random tokens, kept on the server, expire after 8 hours
  const attempts = new Map(); // [F3] login attempts per IP + email
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '20kb' }));
  // [F10] no wildcard CORS; basic security headers
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; object-src 'none'" });
    next();
  });

  // [F1] the browser only gets the public key; the secret stays in a server environment variable
  app.get('/config.js', (req, res) => res.type('js').send("window.PAYMENT_PUBLIC_KEY = 'pk_live_DEMO_PUBLIC_KEY';"));

  app.post('/api/login', (req, res) => {
    const key = req.ip + '|' + String(req.body.email).toLowerCase();
    const a = attempts.get(key) || { n: 0, until: 0 };
    if (a.until > Date.now()) return res.status(429).json({ error: 'too many attempts, try again in 15 minutes' });
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(String(req.body.email || ''));
    if (!u || !verify(String(req.body.password || ''), u.password)) {
      a.n++; if (a.n >= 5) { a.until = Date.now() + 15 * 60 * 1000; a.n = 0; }
      attempts.set(key, a);
      return res.status(401).json({ error: 'wrong email or password' });
    }
    attempts.delete(key);
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, { id: u.id, exp: Date.now() + 8 * 3600 * 1000 });
    res.json({ token });
  });
  const auth = (req, res, next) => {
    const s = sessions.get((req.get('authorization') || '').replace('Bearer ', ''));
    if (!s || s.exp < Date.now()) return res.status(401).json({ error: 'log in first' });
    req.user = db.prepare('SELECT id, email, name, role, plan FROM users WHERE id = ?').get(s.id);
    next();
  };
  const ownInvoice = (req) => db.prepare('SELECT * FROM invoices WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id); // [F5]

  app.get('/api/invoices', auth, (req, res) => { // [F6] placeholders, never pasted text
    res.json(db.prepare("SELECT * FROM invoices WHERE user_id = ? AND client LIKE '%' || ? || '%'").all(req.user.id, String(req.query.search || '')));
  });
  app.get('/api/invoices/:id', auth, (req, res) => { const inv = ownInvoice(req); inv ? res.json(inv) : res.status(404).json({ error: 'not found' }); });
  app.post('/api/invoices', auth, (req, res) => {
    const { client, amount, note } = req.body;
    if (typeof client !== 'string' || !client.trim() || client.length > 200 || !Number.isInteger(amount) || amount < 0) return res.status(400).json({ error: 'client and a whole, positive amount are needed' });
    const r = db.prepare('INSERT INTO invoices (user_id, client, amount, note) VALUES (?, ?, ?, ?)').run(req.user.id, client.trim(), amount, String(note || '').slice(0, 2000));
    res.json({ id: Number(r.lastInsertRowid) });
  });
  app.get('/invoices/:id/view', auth, (req, res) => { // [F9] escaped, plus the CSP header above
    const inv = ownInvoice(req);
    if (!inv) return res.status(404).send('not found');
    res.send(`<h1>Invoice for ${esc(inv.client)}</h1><p>${esc(inv.note)}</p><p>Amount: ${esc(inv.amount)}</p>`);
  });
  app.patch('/api/me', auth, (req, res) => { // [F8] only the fields a user may change
    if (typeof req.body.name !== 'string' || !req.body.name.trim()) return res.status(400).json({ error: 'only name can be changed' });
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(req.body.name.trim().slice(0, 100), req.user.id);
    res.json(db.prepare('SELECT id, email, name, role, plan FROM users WHERE id = ?').get(req.user.id));
  });
  app.get('/api/admin/users', auth, (req, res) => { // [F7] the server checks the role
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'admins only' });
    res.json(db.prepare('SELECT id, email, name, role, plan FROM users').all());
  });

  // [F10] details go to the server log, the client gets a plain message
  app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'something went wrong' }); });
  return app;
}

module.exports = { createApp };
