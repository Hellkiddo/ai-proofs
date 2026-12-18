// Each attack from AUDIT-REPORT.md, run against both versions.
// The vulnerable app must fall to it (proving the problem is real), the fixed app must stop it.
const test = require('node:test');
const assert = require('node:assert');

const APPS = { vulnerable: require('../src/vulnerable'), fixed: require('../src/fixed') };

async function start(which) {
  const server = APPS[which].createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, path, { token, body } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = null; }
    return { status: r.status, text, json, headers: r.headers };
  };
  const login = async (email, password) => (await req('POST', '/api/login', { body: { email, password } })).json?.token;
  return { server, req, login };
}

for (const which of ['vulnerable', 'fixed']) {
  const open = which === 'vulnerable'; // true: the attack is expected to work
  test(`${which} app`, async (t) => {
    const { server, req, login } = await start(which);
    const alice = await login('alice@example.com', 'alice-pass-2026');
    assert.ok(alice, 'Alice can log in');
    try {
      await t.test('V1 secret key in the browser', async () => {
        assert.strictEqual(/sk_live_/.test((await req('GET', '/config.js')).text), open);
      });
      await t.test('V3 unlimited password guessing', async () => {
        let blocked = false;
        for (let i = 0; i < 8; i++) if ((await req('POST', '/api/login', { body: { email: 'bob@example.com', password: 'guess' + i } })).status === 429) blocked = true;
        assert.strictEqual(blocked, !open);
      });
      await t.test('V4 forged session token', async () => {
        const forged = Buffer.from('3').toString('base64'); // "I am user 3, the admin"
        assert.strictEqual((await req('GET', '/api/invoices', { token: forged })).status === 200, open);
      });
      await t.test("V5 Alice reads Bob's invoice", async () => {
        const r = await req('GET', '/api/invoices/3', { token: alice });
        assert.strictEqual(r.status === 200 && r.json.client === 'Bob Private Client', open);
      });
      await t.test('V6 SQL injection in search', async () => {
        const r = await req('GET', '/api/invoices?search=' + encodeURIComponent("%' OR 1=1 --"), { token: alice });
        assert.strictEqual(Array.isArray(r.json) && r.json.some((i) => i.user_id !== 1), open);
      });
      await t.test('V7 + V2 normal user opens the admin list and gets MD5 password hashes', async () => {
        const r = await req('GET', '/api/admin/users', { token: alice });
        assert.strictEqual(r.status === 200, open);
        if (open) { // V2: and the leaked hashes are plain MD5, so a list of common passwords cracks them
          const md5 = require('crypto').createHash('md5').update('alice-pass-2026').digest('hex');
          assert.strictEqual(r.json[0].password, md5);
        }
      });
      await t.test('V8 user makes herself admin', async () => {
        const r = await req('PATCH', '/api/me', { token: alice, body: { name: 'Alice', role: 'admin', plan: 'enterprise' } });
        assert.strictEqual(r.json?.role === 'admin', open);
      });
      await t.test('V9 script stored in a note runs on the page', async () => {
        const id = (await req('POST', '/api/invoices', { token: alice, body: { client: 'X', amount: 1, note: '<script>steal()</script>' } })).json.id;
        const page = (await req('GET', `/invoices/${id}/view`, { token: alice })).text;
        assert.strictEqual(page.includes('<script>steal()</script>'), open);
      });
      await t.test('V10 error reply leaks code details; no security headers', async () => {
        const r = await req('GET', '/api/invoices?search=' + encodeURIComponent("'"), { token: alice });
        assert.strictEqual(/stack|SQLITE|syntax/i.test(r.text), open);
        const h = await req('GET', '/config.js');
        assert.strictEqual(h.headers.get('access-control-allow-origin') === '*', open);
        assert.strictEqual(!h.headers.get('content-security-policy'), open);
      });
      await t.test('the fixed app still works for honest use', { skip: open }, async () => {
        const mine = (await req('GET', '/api/invoices', { token: alice })).json;
        assert.deepStrictEqual(mine.map((i) => i.client).slice(0, 2), ['Green Cafe', 'Blue Books']);
        assert.strictEqual((await req('GET', '/api/invoices?search=Green', { token: alice })).json.length, 1);
        assert.strictEqual((await req('GET', '/api/invoices/1', { token: alice })).json.client, 'Green Cafe');
        const admin = await login('admin@example.com', 'admin-pass-2026');
        assert.strictEqual((await req('GET', '/api/admin/users', { token: admin })).status, 200);
        assert.strictEqual((await req('PATCH', '/api/me', { token: alice, body: { name: 'Alice B' } })).json.name, 'Alice B');
      });
    } finally { server.close(); }
  });
}
