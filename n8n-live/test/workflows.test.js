// Runs the real Code-node scripts from the built workflows with n8n's $json / $ / static data stubbed.
//   npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { files, IDS } = require('../build');
const L = require('../src/demo-logic');

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const nodeOf = (wf, name) => {
  const n = wf.nodes.find((x) => x.name === name);
  assert.ok(n, `node ${name} exists`);
  return n;
};
// Runs one Code node the way n8n's "run once for each item" mode does.
function runCode(wf, name, { json = {}, binary, refs = {}, store = {} } = {}) {
  const code = nodeOf(wf, name).parameters.jsCode;
  const fn = new AsyncFunction('$json', '$input', '$', '$getWorkflowStaticData', code);
  const $ = (ref) => {
    assert.ok(ref in refs, `test gave data for $('${ref}')`);
    return { item: refs[ref] };
  };
  return fn(json, { item: { json, binary } }, $, () => store);
}
const claudeText = (text, stop_reason = 'end_turn') => ({
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }],
  stop_reason,
});

const d1 = files['demo-1-bouni-ai-bot.json'];
const d2 = files['demo-2-lead-pitch-generator.json'];
const d3 = files['demo-3-invoice-parser.json'];

test('every workflow is well formed', () => {
  for (const [file, wf] of Object.entries(files)) {
    const names = new Set(wf.nodes.map((x) => x.name));
    assert.equal(names.size, wf.nodes.length, `${file}: node names are unique`);
    for (const [from, c] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), `${file}: ${from} exists`);
      for (const out of c.main) for (const l of out) assert.ok(names.has(l.node), `${file}: ${l.node} exists`);
    }
    for (const x of wf.nodes.filter((y) => y.type === 'n8n-nodes-base.code')) {
      assert.doesNotThrow(() => new AsyncFunction('$json', '$input', '$', '$getWorkflowStaticData', x.parameters.jsCode), `${file}: ${x.name} compiles`);
    }
    for (const x of wf.nodes.filter((y) => y.type === 'n8n-nodes-base.httpRequest')) {
      assert.equal(x.parameters.url, 'https://api.anthropic.com/v1/messages');
      assert.equal(x.onError, 'continueErrorOutput', `${file}: Claude failures go to the error branch`);
      assert.deepEqual(x.credentials.httpHeaderAuth.id, '', `${file}: no credential is shipped`);
    }
    assert.equal(wf.settings.saveDataSuccessExecution, 'none', `${file}: successful runs are not stored`);
    assert.doesNotMatch(JSON.stringify(wf), /sk-ant-|x-api-key":\s*"[^"]/, `${file}: no key inside`);
  }
});

test('public triggers allow only the portfolio site and keep fixed ids', () => {
  const chat = nodeOf(d1, 'Website chat');
  assert.equal(chat.parameters.public, true);
  assert.equal(chat.parameters.options.responseMode, 'lastNode');
  assert.match(chat.parameters.options.allowedOrigins, /^https:\/\/abdur-rashid\.com,https:\/\/www\.abdur-rashid\.com$/);
  assert.equal(chat.webhookId, IDS.chat);
  assert.equal(nodeOf(d2, 'Lead form (POST)').parameters.options.allowedOrigins, chat.parameters.options.allowedOrigins);
  assert.equal(nodeOf(d3, 'Upload receipt').parameters.options.path, 'invoice-parser');
});

test('demo 1: 5 messages per visitor, then a limit message without calling Claude', async () => {
  const store = {};
  const sessionId = 'visitor-abc123';
  for (let i = 1; i <= 5; i++) {
    const out = await runCode(d1, 'Limit + build request', { json: { sessionId, chatInput: `question ${i}` }, store });
    assert.equal(out.json.allowed, true, `message ${i} allowed`);
    assert.equal(out.json.request.model, 'claude-haiku-5-5');
    assert.equal(out.json.request.fallbacks, undefined, 'Haiku 5.5 has no server-side fallback');
  }
  const sixth = await runCode(d1, 'Limit + build request', { json: { sessionId, chatInput: 'question 6' }, store });
  assert.equal(sixth.json.allowed, false);
  assert.match(sixth.json.output, /5 messages per visitor/);
  const other = await runCode(d1, 'Limit + build request', { json: { sessionId: 'someone-else-1', chatInput: 'hi' }, store });
  assert.equal(other.json.allowed, true, 'another visitor still gets answers');
});

test('demo 1: daily cap for everyone together', async () => {
  const store = {};
  for (let i = 0; i < L.BOT_LIMITS.perDay; i++) {
    await runCode(d1, 'Limit + build request', { json: { sessionId: `visitor-${String(i).padStart(6, '0')}`, chatInput: 'hi' }, store });
  }
  const late = await runCode(d1, 'Limit + build request', { json: { sessionId: 'latecomer-1', chatInput: 'hi' }, store });
  assert.equal(late.json.allowed, false);
  assert.match(late.json.output, /Today's demo limit/);
});

test('demo 1: remembers the conversation and answers from the catalog only', async () => {
  const store = {};
  const json = { sessionId: 'visitor-mem001', chatInput: 'ANC earbuds er dam koto?' };
  const first = await runCode(d1, 'Limit + build request', { json, store });
  const sys = first.json.request.system[0].text;
  assert.match(sys, /ANC Wireless Earbuds Pro — ৳1490 \(regular ৳2990\)/);
  assert.match(sys, /inside Dhaka ৳80, outside Dhaka ৳150/);
  assert.match(sys, /no real order was placed/);
  const reply = await runCode(d1, 'Reply + remember', { json: claudeText('ANC Wireless Earbuds Pro ৳1490.'), refs: { 'Limit + build request': first }, store });
  assert.equal(reply.json.output, 'ANC Wireless Earbuds Pro ৳1490.');
  const second = await runCode(d1, 'Limit + build request', { json: { ...json, chatInput: 'order korbo' }, store });
  assert.deepEqual(second.json.request.messages.map((m) => m.role), ['user', 'assistant', 'user']);
});

test('demo 1: a refusal or empty reply becomes the safe reply', async () => {
  const store = {};
  const first = await runCode(d1, 'Limit + build request', { json: { sessionId: 'visitor-ref001', chatInput: 'x' }, store });
  const refused = await runCode(d1, 'Reply + remember', { json: { content: [], stop_reason: 'refusal' }, refs: { 'Limit + build request': first }, store });
  assert.equal(refused.json.output, L.BOT_SAFE_REPLY);
  assert.equal((store.chats.s['visitor-ref001'] || []).length, 0, 'nothing remembered after a failure');
  const safe = await runCode(d1, 'Safe reply', {});
  assert.equal(safe.json.output, L.BOT_SAFE_REPLY);
});

test('demo 2: valid lead builds a request without the email', async () => {
  const store = {};
  const body = { name: 'Sara Khan', email: 'Sara@Example.com', business_type: 'Dental clinic' };
  const out = await runCode(d2, 'Check + limit', { json: { body }, store });
  assert.equal(out.json.ok, true);
  const req = JSON.stringify(out.json.request);
  assert.doesNotMatch(req, /example\.com/i, 'email is not sent to the AI');
  assert.match(req, /<first_name>Sara<\/first_name>/);
  assert.equal(out.json.request.output_config.format.type, 'json_schema');
  assert.doesNotMatch(JSON.stringify(store), /example\.com/i, 'email is not stored');
});

test('demo 2: bad input, bots and repeat emails are refused', async () => {
  const store = {};
  const bad = await runCode(d2, 'Check + limit', { json: { body: { name: 'A', email: 'nope', business_type: '' } }, store });
  assert.equal(bad.json.code, 400);
  assert.match(bad.json.body.message, /name, email, business type/);
  const bot = await runCode(d2, 'Check + limit', { json: { body: { name: 'Bot', email: 'b@b.com', business_type: 'spam', company_site: 'x' } }, store });
  assert.equal(bot.json.code, 400);
  const body = { name: 'Rafi', email: 'rafi@shop.com', business_type: 'Online clothing shop' };
  for (let i = 0; i < 3; i++) assert.equal((await runCode(d2, 'Check + limit', { json: { body }, store })).json.ok, true);
  const fourth = await runCode(d2, 'Check + limit', { json: { body }, store });
  assert.equal(fourth.json.code, 429);
});

test('demo 2: reply is {status, pitch}; broken AI output is a 503', async () => {
  const good = await runCode(d2, 'Read pitch', { json: claudeText(JSON.stringify({ pitch: 'Hi Sara, ...', ideas: ['a', 'b', 'c', 'd'] })) });
  assert.equal(good.json.code, 200);
  assert.equal(good.json.body.status, 'success');
  assert.equal(good.json.body.pitch, 'Hi Sara, ...');
  assert.equal(good.json.body.ideas.length, 3);
  const cut = await runCode(d2, 'Read pitch', { json: claudeText('{"pitch": "Hi', 'max_tokens') });
  assert.equal(cut.json.code, 503);
  const failed = await runCode(d2, 'AI failed', {});
  assert.equal(failed.json.body.status, 'error');
});

test('demo 3: PDF and image become the right Claude blocks; other files are refused', async () => {
  const b64 = Buffer.from('%PDF-1.4 sample').toString('base64');
  const pdf = await runCode(d3, 'Check, limit, build request', {
    json: { file_b64: b64 }, refs: { 'Upload receipt': { json: {}, binary: { receipt: { mimeType: 'application/pdf' } } } }, store: {},
  });
  assert.equal(pdf.json.ok, true);
  assert.equal(pdf.json.request.messages[0].content[0].type, 'document');
  const png = await runCode(d3, 'Check, limit, build request', {
    json: { file_b64: b64 }, refs: { 'Upload receipt': { json: {}, binary: { receipt: { mimeType: 'image/png' } } } }, store: {},
  });
  assert.equal(png.json.request.messages[0].content[0].type, 'image');
  const exe = await runCode(d3, 'Check, limit, build request', {
    json: { file_b64: b64 }, refs: { 'Upload receipt': { json: {}, binary: { receipt: { mimeType: 'application/x-msdownload' } } } }, store: {},
  });
  assert.equal(exe.json.ok, false);
  assert.match(exe.json.html, /JPG, PNG, WEBP, GIF or PDF/);
  const big = await runCode(d3, 'Check, limit, build request', {
    json: { file_b64: 'A'.repeat(7 * 1024 * 1024) }, refs: { 'Upload receipt': { json: {}, binary: { receipt: { mimeType: 'image/jpeg' } } } }, store: {},
  });
  assert.match(big.json.html, /larger than 5 MB/);
});

test('demo 3: result page shows the data and escapes anything the file contains', async () => {
  const data = {
    is_receipt: true, vendor_name: '<script>alert(1)</script> Shop', date: '2026-12-01', currency: 'BDT',
    items: [{ description: 'Tea', quantity: 2, unit_price: 20, line_total: 40 }], total_amount: 1540.5, notes: '',
  };
  const out = await runCode(d3, 'Make result page', { json: claudeText(JSON.stringify(data)) });
  assert.doesNotMatch(out.json.html, /<script>/);
  assert.match(out.json.html, /&lt;script&gt;/);
  assert.match(out.json.html, /Total: 1,540.50 BDT/);
  const notReceipt = await runCode(d3, 'Make result page', { json: claudeText(JSON.stringify({ ...data, is_receipt: false, notes: 'A cat photo.' })) });
  assert.match(notReceipt.json.html, /does not look like a receipt/);
  const broken = await runCode(d3, 'Make result page', { json: claudeText('not json') });
  assert.match(broken.json.html, /Could not read this file/);
});

test('daily limits reset at midnight in Dhaka', () => {
  const store = {};
  const t = Date.UTC(2026, 11, 18, 17, 59); // 23:59 in Dhaka
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, true);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, false);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t + 2 * 60 * 1000).ok, true, 'new day in Dhaka');
});
