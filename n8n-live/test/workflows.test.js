// Runs the real Code-node scripts from the built workflows with n8n's $json / $ / static data stubbed.
//   npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { files, IDS, TELEGRAM_CHAT_PLACEHOLDER, EMAIL_FROM_PLACEHOLDER, OWNER_INBOX_PLACEHOLDER } = require('../build');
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
// What the website's chat sends, as the webhook passes it on: the body, and the visitor's address from Caddy.
const chat = (sessionId, chatInput, ip = '203.0.113.7') =>
  ({ body: { action: 'sendMessage', sessionId, chatInput }, headers: { 'x-forwarded-for': ip } });
const d2 = files['demo-2-lead-pitch-generator.json'];
const d3 = files['demo-3-invoice-parser.json'];
const d3b = files['demo-3b-receipt-api.json'];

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
  // The chat is a plain webhook at the Chat Trigger's address, so the website's URL did not change.
  const hook = nodeOf(d1, 'Website chat');
  assert.equal(hook.type, 'n8n-nodes-base.webhook');
  assert.equal(hook.parameters.httpMethod, 'POST');
  assert.equal(hook.parameters.path, `${IDS.chat}/chat`);
  assert.equal(hook.parameters.responseMode, 'lastNode');
  assert.equal(hook.parameters.options.ignoreBots, true);
  assert.match(hook.parameters.options.allowedOrigins, /^https:\/\/abdur-rashid\.com,https:\/\/www\.abdur-rashid\.com$/);
  assert.equal(nodeOf(d2, 'Lead form (POST)').parameters.options.allowedOrigins, hook.parameters.options.allowedOrigins);
  assert.equal(nodeOf(d3, 'Upload receipt').parameters.options.path, 'invoice-parser');
});

test('demo 1: 5 messages per visitor, then a limit message without calling Claude', async () => {
  const store = {};
  const sessionId = 'visitor-abc123';
  for (let i = 1; i <= 5; i++) {
    const out = await runCode(d1, 'Limit + build request', { json: chat(sessionId, `question ${i}`), store });
    assert.equal(out.json.allowed, true, `message ${i} allowed`);
    assert.equal(out.json.request.model, 'claude-haiku-5-5');
    assert.equal(out.json.request.fallbacks, undefined, 'Haiku 5.5 has no server-side fallback');
  }
  const sixth = await runCode(d1, 'Limit + build request', { json: chat(sessionId, 'question 6'), store });
  assert.equal(sixth.json.allowed, false);
  assert.match(sixth.json.output, /5 messages per visitor/);
  const other = await runCode(d1, 'Limit + build request', { json: chat('someone-else-1', 'hi'), store });
  assert.equal(other.json.allowed, true, 'another visitor still gets answers');
});

test('demo 1: new sessions from one network stop at 20 messages a day; other networks go on', async () => {
  const store = {};
  for (let i = 0; i < L.BOT_NET_LIMITS.perKey; i++) {
    const out = await runCode(d1, 'Limit + build request', { json: chat(`script-${String(Math.floor(i / 5)).padStart(4, '0')}`, `q${i}`), store });
    assert.equal(out.json.allowed, true, `message ${i + 1} allowed`);
  }
  const fresh = await runCode(d1, 'Limit + build request', { json: chat('brand-new-session', 'hi'), store });
  assert.equal(fresh.json.allowed, false, 'a new session id does not get round the network limit');
  assert.match(fresh.json.output, /Many messages came from this network today/);
  assert.equal(store.quota.keys['brand-new-session'], undefined, 'a refused message uses no session quota');
  const elsewhere = await runCode(d1, 'Limit + build request', { json: chat('brand-new-session', 'hi', '192.0.2.10'), store });
  assert.equal(elsewhere.json.allowed, true);
});

test('demo 1: daily cap for everyone together', async () => {
  const store = {};
  for (let i = 0; i < L.BOT_LIMITS.perDay; i++) {
    await runCode(d1, 'Limit + build request', { json: chat(`visitor-${String(i).padStart(6, '0')}`, 'hi', `198.51.100.${i % 250}`), store });
  }
  const late = await runCode(d1, 'Limit + build request', { json: chat('latecomer-1', 'hi', '192.0.2.99'), store });
  assert.equal(late.json.allowed, false);
  assert.match(late.json.output, /Today's demo limit/);
});

test('demo 1: remembers the conversation and answers from the catalog only', async () => {
  const store = {};
  const first = await runCode(d1, 'Limit + build request', { json: chat('visitor-mem001', 'ANC earbuds er dam koto?'), store });
  const sys = first.json.request.system[0].text;
  assert.match(sys, /ANC Wireless Earbuds Pro — ৳1490 \(regular ৳2990\)/);
  assert.match(sys, /inside Dhaka ৳80, outside Dhaka ৳150/);
  assert.match(sys, /no real order was placed/);
  const reply = await runCode(d1, 'Reply + remember', { json: claudeText('ANC Wireless Earbuds Pro ৳1490.'), refs: { 'Limit + build request': first }, store });
  assert.equal(reply.json.output, 'ANC Wireless Earbuds Pro ৳1490.');
  const second = await runCode(d1, 'Limit + build request', { json: chat('visitor-mem001', 'order korbo'), store });
  assert.deepEqual(second.json.request.messages.map((m) => m.role), ['user', 'assistant', 'user']);
});

test('demo 1: a refusal or empty reply becomes the safe reply', async () => {
  const store = {};
  const first = await runCode(d1, 'Limit + build request', { json: chat('visitor-ref001', 'x'), store });
  const refused = await runCode(d1, 'Reply + remember', { json: { content: [], stop_reason: 'refusal' }, refs: { 'Limit + build request': first }, store });
  assert.equal(refused.json.output, L.BOT_SAFE_REPLY);
  assert.equal((store.chats.s['visitor-ref001'] || []).length, 0, 'nothing remembered after a failure');
  const safe = await runCode(d1, 'Safe reply', {});
  assert.equal(safe.json.output, L.BOT_SAFE_REPLY);
});

test('demo 2: new emails from one network stop at 6 pitches a day; other networks go on', async () => {
  const store = {};
  const from = (i, ip = '203.0.113.7') => ({ body: { name: 'Sara', email: `s${i}@example.com`, business_type: 'Clinic' }, headers: { 'x-forwarded-for': ip } });
  for (let i = 0; i < L.PITCH_NET_LIMITS.perKey; i++) assert.equal((await runCode(d2, 'Check + limit', { json: from(i), store })).json.ok, true);
  const seventh = await runCode(d2, 'Check + limit', { json: from(99), store });
  assert.equal(seventh.json.ok, false);
  assert.equal(seventh.json.code, 429);
  assert.match(seventh.json.body.message, /from this network/);
  assert.equal((await runCode(d2, 'Check + limit', { json: from(99, '192.0.2.10'), store })).json.ok, true);
  assert.doesNotMatch(JSON.stringify(store), /203\.0\.113|example\.com/, 'only hashes are kept');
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

// What "Check + limit" hands on for an accepted lead.
const asked = (first = 'Sara', business_type = 'Dental clinic', key = 'k1') => ({ 'Check + limit': { json: { ok: true, lead: { first, business_type }, key,
  owner_lead: { name: `${first} Khan`, email: `${first.toLowerCase()}@example.com`, business_type, wants_email: false } } } });
const pitchReply = (extra) => claudeText(JSON.stringify({ pitch: 'Hi Sara, ...', ideas: ['a', 'b', 'c'], ...extra }));

test('demo 2: reply is {status, pitch}; broken AI output is a 503', async () => {
  const good = await runCode(d2, 'Read pitch', { json: claudeText(JSON.stringify({ pitch: 'Hi Sara, ...', ideas: ['a', 'b', 'c', 'd'] })), refs: asked() });
  assert.equal(good.json.code, 200);
  assert.equal(good.json.body.status, 'success');
  assert.equal(good.json.body.pitch, 'Hi Sara, ...');
  assert.equal(good.json.body.ideas.length, 3);
  const cut = await runCode(d2, 'Read pitch', { json: claudeText('{"pitch": "Hi', 'max_tokens'), refs: asked() });
  assert.equal(cut.json.code, 503);
  const failed = await runCode(d2, 'AI failed', { refs: asked() });
  assert.equal(failed.json.body.status, 'error');
});

test('demo 2: the lead handed on keeps first name and business type; the email goes only to the owner email', async () => {
  const store = {};
  const out = await runCode(d2, 'Check + limit', { json: { body: { name: 'Sara Khan', email: 'Sara@Example.com', business_type: 'Dental clinic' } }, store });
  assert.deepEqual(out.json.lead, { first: 'Sara', business_type: 'Dental clinic' });
  assert.equal(out.json.key, L.hashKey('sara@example.com'));
  assert.doesNotMatch(JSON.stringify(out.json.request), /example\.com|Khan/i, 'never sent to the AI');
  assert.doesNotMatch(JSON.stringify(store), /example\.com|Sara/i, 'not kept on the server');
  const { owner_lead, ...rest } = out.json;
  assert.doesNotMatch(JSON.stringify(rest), /example\.com/i, 'no tick: the email is nowhere but the owner email');
  assert.deepEqual(owner_lead, { name: 'Sara Khan', email: 'sara@example.com', business_type: 'Dental clinic', wants_email: false });
});

test('demo 2: the owner gets an email for every lead, hot or not, and even when the AI fails', async () => {
  const idea = { name: 'Booking reminders', trigger: 'New booking', steps: ['SMS the day before'], result: 'Fewer no-shows' };
  const hot = await runCode(d2, 'Read pitch', { json: pitchReply({ ideas: [idea], fit_score: 9, fit_reason: 'Many bookings.' }), refs: asked(), store: {} });
  assert.equal(hot.json.owner.subject, '🔥 New demo lead: Sara Khan (Dental clinic) · score 9/10');
  assert.equal(hot.json.owner.replyTo, 'sara@example.com', 'replying to the email writes to the lead');
  assert.match(hot.json.owner.text, /Email: sara@example\.com/);
  assert.match(hot.json.owner.text, /Score: score 9\/10 · Many bookings\./);
  assert.match(hot.json.owner.text, /Asked for the reply by email: no/);
  assert.match(hot.json.owner.text, /The reply they saw:\nHi Sara, \.\.\./);
  assert.match(hot.json.owner.text, /1\. Booking reminders \(New booking → SMS the day before → Fewer no-shows\)/);
  assert.doesNotMatch(JSON.stringify(hot.json.body), /example\.com/i, 'the page reply does not echo the email');

  const cold = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 4, fit_reason: 'Small.' }), refs: asked(), store: {} });
  assert.equal(cold.json.alert, false);
  assert.equal(cold.json.owner.subject, 'New demo lead: Sara Khan (Dental clinic) · score 4/10', 'a cold lead is emailed too, without the fire');

  const cut = await runCode(d2, 'Read pitch', { json: claudeText('{"pitch": "Hi', 'max_tokens'), refs: asked(), store: {} });
  assert.equal(cut.json.code, 503);
  assert.match(cut.json.owner.subject, /AI failed$/);
  assert.match(cut.json.owner.text, /could not write a pitch/);
  const failed = await runCode(d2, 'AI failed', { refs: asked() });
  assert.equal(failed.json.owner.replyTo, 'sara@example.com');
  assert.match(failed.json.owner.subject, /AI failed$/);
});

test('demo 2: the owner email escapes what the visitor typed', async () => {
  const bad = asked('<b>x</b>', '<script>alert(1)</script>');
  const out = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 5, fit_reason: '<img src=x>' }), refs: bad, store: {} });
  assert.doesNotMatch(out.json.owner.html, /<script>|<img|<b>x/);
  assert.match(out.json.owner.html, /&lt;script&gt;/);
});

test('demo 2: a lead scoring 8+ alerts Telegram once, shows the visitor the message, and leaves the email out', async () => {
  const store = {};
  const hot = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 9, fit_reason: 'Many bookings to follow up.' }), refs: asked(), store });
  assert.equal(hot.json.code, 200);
  assert.equal(hot.json.alert, true);
  assert.equal(hot.json.body.hot, true);
  assert.equal(hot.json.body.alerted, true);
  assert.equal(hot.json.body.score, 9);
  assert.equal(hot.json.body.alert_text, hot.json.alertText, 'the visitor sees the exact text the owner got');
  assert.match(hot.json.alertText, /score 9\/10/);
  assert.match(hot.json.alertText, /Name: Sara/);
  assert.match(hot.json.alertText, /Business: Dental clinic/);
  assert.match(hot.json.alertText, /Why: Many bookings to follow up\./);
  assert.doesNotMatch(hot.json.alertText, /@/, 'no email in the alert');
  assert.doesNotMatch(JSON.stringify(store), /Sara|Dental/, 'only the hash is kept for the alert limit');

  const again = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 10, fit_reason: 'x' }), refs: asked(), store });
  assert.equal(again.json.alert, false, 'one alert per email a day');
  assert.equal(again.json.body.hot, true);
  assert.equal(again.json.body.alerted, false);
  assert.equal(again.json.alertText, '');
});

test('demo 2: scores under 8, missing or out of range never alert', async () => {
  for (const extra of [{ fit_score: 7, fit_reason: 'ok' }, {}, { fit_score: 11 }, { fit_score: '9' }, { fit_score: 8.5 }]) {
    const out = await runCode(d2, 'Read pitch', { json: pitchReply(extra), refs: asked(), store: {} });
    assert.equal(out.json.code, 200, JSON.stringify(extra));
    assert.equal(out.json.alert, false, JSON.stringify(extra));
    assert.equal(out.json.body.hot, false, JSON.stringify(extra));
  }
  const failed = await runCode(d2, 'Read pitch', { json: claudeText('{"pitch": "Hi', 'max_tokens'), refs: asked(), store: {} });
  assert.equal(failed.json.alert, false, 'a broken reply never alerts');
});

test('demo 2: at most 20 Telegram alerts a day for everyone', async () => {
  const store = {};
  let sent = 0;
  for (let i = 0; i < 25; i++) {
    const out = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 9, fit_reason: 'r' }), refs: asked('Sara', 'Clinic', `k${i}`), store });
    if (out.json.alert) sent++;
  }
  assert.equal(sent, L.ALERT_LIMITS.perDay);
  assert.equal(sent, 20);
});

test('demo 2: the Telegram branch is wired after the reply, ships no chat id or token, and cannot break the reply', () => {
  const read = d2.connections['Read pitch'].main[0].map((l) => l.node);
  assert.deepEqual(read, ['Send JSON', 'Hot?', 'Email it?', 'Email the owner']);
  assert.deepEqual(d2.connections['AI failed'].main[0].map((l) => l.node), ['Send JSON', 'Email the owner'], 'the owner hears about a lead even when the AI fails');
  assert.ok(nodeOf(d2, 'Send JSON').position[1] < nodeOf(d2, 'Email the owner').position[1], 'n8n answers before it emails the owner');
  assert.ok(nodeOf(d2, 'Send JSON').position[1] < nodeOf(d2, 'Hot?').position[1], 'n8n runs the reply branch first');
  assert.ok(nodeOf(d2, 'Send JSON').position[1] < nodeOf(d2, 'Email it?').position[1], 'n8n answers before it emails');
  assert.deepEqual(d2.connections['Hot?'].main[0].map((l) => l.node), ['Telegram: hot lead']);
  assert.equal(nodeOf(d2, 'Hot?').parameters.conditions.conditions[0].leftValue, '={{ $json.alert }}');
  const tg = nodeOf(d2, 'Telegram: hot lead');
  assert.equal(tg.type, 'n8n-nodes-base.telegram');
  assert.equal(tg.parameters.chatId, TELEGRAM_CHAT_PLACEHOLDER);
  assert.equal(tg.parameters.text, '={{ $json.alertText }}');
  assert.equal(tg.parameters.additionalFields.parse_mode, undefined, 'plain text, so visitor text is not formatted');
  assert.equal(tg.onError, 'continueRegularOutput');
  assert.equal(tg.credentials.telegramApi.id, '');
  assert.doesNotMatch(JSON.stringify(d2), /\d{8,10}:[A-Za-z0-9_-]{30,}/, 'no bot token inside');
});

test('demo 2: with "Email me this reply" ticked, the reply goes to that inbox and the email reaches only the email node', async () => {
  const store = {};
  const body = { name: 'Sara Khan', email: 'Sara@Example.com', business_type: 'Dental clinic', send_copy: true };
  const chk = await runCode(d2, 'Check + limit', { json: { body }, store });
  assert.equal(chk.json.send_to, 'sara@example.com');
  assert.doesNotMatch(JSON.stringify(chk.json.request), /example\.com/i, 'still not sent to the AI');
  assert.doesNotMatch(JSON.stringify(store), /example\.com/i, 'still not stored');
  const idea = { name: 'Booking reminders', trigger: 'New booking', steps: ['SMS the day before'], result: 'Fewer no-shows' };
  const out = await runCode(d2, 'Read pitch', { json: pitchReply({ ideas: [idea], fit_score: 9, fit_reason: 'Many bookings.' }), refs: { 'Check + limit': { json: chk.json } }, store });
  assert.equal(out.json.body.emailing, true);
  assert.equal(out.json.email.to, 'sara@example.com');
  assert.equal(out.json.email.subject, 'Your automation ideas for Dental clinic');
  assert.match(out.json.email.text, /Booking reminders\n   New booking → SMS the day before → Fewer no-shows/);
  assert.doesNotMatch(out.json.alertText, /@/, 'the Telegram alert still has no email');
  assert.doesNotMatch(JSON.stringify(out.json.body), /example\.com/i, 'the page reply does not echo the email');
});

test('demo 2: without the tick no email is sent, and lead text is escaped in the HTML email', async () => {
  const chk = await runCode(d2, 'Check + limit', { json: { body: { name: 'Sara', email: 's@example.com', business_type: 'Clinic' } }, store: {} });
  assert.equal(chk.json.send_to, undefined);
  const out = await runCode(d2, 'Read pitch', { json: pitchReply({ fit_score: 3, fit_reason: 'x' }), refs: { 'Check + limit': { json: chk.json } }, store: {} });
  assert.equal(out.json.email, null);
  assert.equal(out.json.body.emailing, false);
  const mail = L.pitchEmail({ first: 'A', business_type: 'Shop' }, { pitch: '<b>hi</b>', ideas: [{ name: '<img src=x>', trigger: '', steps: [], result: '' }] });
  assert.doesNotMatch(mail.html, /<b>hi<\/b>|<img src=x>/);
  assert.match(mail.html, /&lt;b&gt;hi&lt;\/b&gt;/);
});

test('demo 2: the owner email ships no address and cannot break the reply', () => {
  const n = nodeOf(d2, 'Email the owner');
  assert.equal(n.type, 'n8n-nodes-base.emailSend');
  assert.equal(n.parameters.toEmail, OWNER_INBOX_PLACEHOLDER);
  assert.equal(n.parameters.fromEmail, EMAIL_FROM_PLACEHOLDER);
  assert.equal(n.parameters.options.replyTo, '={{ $json.owner.replyTo }}');
  assert.equal(n.onError, 'continueRegularOutput');
  assert.equal(n.credentials.smtp.id, '');
});

test('demo 2: the email step ships no address or password and cannot break the reply', () => {
  assert.deepEqual(d2.connections['Email it?'].main[0].map((l) => l.node), ['Email the reply']);
  const em = nodeOf(d2, 'Email the reply');
  assert.equal(em.type, 'n8n-nodes-base.emailSend');
  assert.equal(em.parameters.fromEmail, EMAIL_FROM_PLACEHOLDER);
  assert.equal(em.parameters.toEmail, '={{ $json.email.to }}');
  assert.equal(em.onError, 'continueRegularOutput');
  assert.equal(em.credentials.smtp.id, '');
});

test('demo 2: the pitch request asks for a fit score and says how to judge it', async () => {
  const out = await runCode(d2, 'Check + limit', { json: { body: { name: 'Rafi', email: 'r@shop.com', business_type: 'Online clothing shop' } }, store: {} });
  const schema = out.json.request.output_config.format.schema;
  assert.deepEqual(schema.required, ['pitch', 'ideas', 'fit_score', 'fit_reason']);
  assert.equal(schema.properties.fit_score.type, 'integer');
  assert.match(out.json.request.system[0].text, /fit_score from 1 to 10/);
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

test('demo 1: the bot is told that "ki ase" asks what the shop sells, not how it is', () => {
  const sys = L.botSystem(require('../src/bouni-shop.json'));
  assert.match(sys, /"কি আছে", "কি কি আছে", "ki ase", "ki ki ase"/);
  assert.match(sys, /Never read them as "how are you"/);
  assert.match(sys, /Never talk about your own feelings/);
});

test('demo 2: each idea comes back as a flow; strings and junk are handled', async () => {
  const flowIdea = { name: 'Order follow-up', trigger: 'New order on your website', steps: ['Send receipt by SMS', 'Say thank you'], result: 'Customer feels looked after' };
  const out = await runCode(d2, 'Read pitch', { json: pitchReply({ ideas: [flowIdea, 'Daily sales summary', { name: '' }, 42, { ...flowIdea, name: 'Stock alert', steps: ['a', 'b', 'c', 'd'] }] }), refs: asked(), store: {} });
  assert.equal(out.json.code, 200);
  const ideas = out.json.body.ideas;
  assert.equal(ideas.length, 3);
  assert.deepEqual(ideas[0], flowIdea);
  assert.deepEqual(ideas[1], { name: 'Daily sales summary', trigger: '', steps: [], result: '' });
  assert.equal(ideas[2].name, 'Stock alert');
  assert.equal(ideas[2].steps.length, 3, 'at most 3 steps');
  const req = (await runCode(d2, 'Check + limit', { json: { body: { name: 'Rafi', email: 'r@shop.com', business_type: 'Online shop' } }, store: {} })).json.request;
  const item = req.output_config.format.schema.properties.ideas.items;
  assert.deepEqual(item.required, ['name', 'trigger', 'steps', 'result']);
});

test('demo 3: the result is laid out as sheet rows, with a tab-separated copy for Excel or Google Sheets', async () => {
  const data = {
    is_receipt: true, vendor_name: 'Rahman Store', date: '2026-12-01', currency: 'BDT',
    items: [{ description: 'Tea\tleaves', quantity: 2, unit_price: 20, line_total: 40 }, { description: 'Sugar', quantity: 1, unit_price: 90, line_total: 90 }],
    total_amount: 130, notes: '',
  };
  assert.deepEqual(L.sheetRows(data)[1], ['2026-12-01', 'Rahman Store', 'Sugar', 1, 90, 90, 'BDT']);
  const tsv = L.sheetTsv(data).split('\n');
  assert.equal(tsv.length, 3, 'header and two rows');
  assert.equal(tsv[0], L.SHEET_HEAD.join('\t'));
  assert.equal(tsv[1].split('\t').length, 7, 'a tab inside a cell does not add a column');
  const out = await runCode(d3, 'Make result page', { json: claudeText(JSON.stringify(data)) });
  assert.match(out.json.html, /Receipts\.xlsx/);
  assert.match(out.json.html, /Rahman Store/);
  assert.match(out.json.html, /2026-12-01\tRahman Store\tSugar\t1\t90\t90\tBDT/);
  const none = L.sheetRows({ ...data, items: [] });
  assert.equal(none.length, 1, 'a receipt with no readable items still gives one row with the total');
  assert.equal(none[0][5], 130);
});

test('demo 3b: the website API accepts one image or PDF as JSON, refuses other files, and keeps a per-visitor limit', async () => {
  const hook = nodeOf(d3b, 'Receipt from website (POST)');
  assert.equal(hook.parameters.path, 'receipt-read');
  assert.equal(hook.webhookId, IDS.receiptApi);
  assert.equal(hook.parameters.options.allowedOrigins, nodeOf(d2, 'Lead form (POST)').parameters.options.allowedOrigins);
  const b64 = Buffer.from('%PDF-1.4 sample').toString('base64');
  const headers = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
  const store = {};
  const ok = await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'bill-1.pdf', mime: 'application/pdf', file_b64: 'data:application/pdf;base64,' + b64 } }, store });
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.name, 'bill-1.pdf');
  assert.equal(ok.json.request.messages[0].content[0].type, 'document');
  assert.equal(ok.json.request.messages[0].content[0].source.data, b64, 'the data: prefix is removed');
  assert.doesNotMatch(JSON.stringify(store), /203\.0\.113\.7/, 'the IP is kept only as a hash');
  const exe = await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'x.exe', mime: 'application/x-msdownload', file_b64: b64 } }, store });
  assert.equal(exe.json.code, 400);
  assert.equal(exe.json.body.name, 'x.exe');
  const empty = await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'a.png', mime: 'image/png' } }, store });
  assert.equal(empty.json.code, 400);
  const big = await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'b.png', mime: 'image/png', file_b64: 'A'.repeat(7 * 1024 * 1024) } }, store });
  assert.equal(big.json.code, 400);
  assert.match(big.json.body.message, /5 MB/);
  for (let i = 1; i < L.RECEIPT_API_LIMITS.perKey; i++) {
    assert.equal((await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'r.png', mime: 'image/png', file_b64: b64 } }, store })).json.ok, true);
  }
  const over = await runCode(d3b, 'Check, limit, build request', { json: { headers, body: { name: 'r.png', mime: 'image/png', file_b64: b64 } }, store });
  assert.equal(over.json.code, 429);
  const other = await runCode(d3b, 'Check, limit, build request', { json: { headers: { 'x-forwarded-for': '198.51.100.2' }, body: { name: 'r.png', mime: 'image/png', file_b64: b64 } }, store });
  assert.equal(other.json.ok, true, 'another visitor is not blocked');
});

test('demo 3b: the reply is clean data with the file name; broken AI output and failures are errors', async () => {
  const refs = { 'Check, limit, build request': { json: { ok: true, name: 'bill-1.pdf' } } };
  const data = { is_receipt: true, vendor_name: 'Rahman Store', date: '2026-12-01', currency: 'BDT', items: [{ description: 'Tea', quantity: '2', unit_price: 20, line_total: 40, extra: 'x' }], total_amount: 40, notes: '' };
  const good = await runCode(d3b, 'Read receipt', { json: claudeText(JSON.stringify(data)), refs });
  assert.equal(good.json.body.status, 'success');
  assert.equal(good.json.body.name, 'bill-1.pdf');
  assert.deepEqual(good.json.body.data.items[0], { description: 'Tea', quantity: 2, unit_price: 20, line_total: 40 });
  const bad = await runCode(d3b, 'Read receipt', { json: claudeText('not json'), refs });
  assert.equal(bad.json.body.status, 'error');
  assert.equal(bad.json.body.name, 'bill-1.pdf');
  const failed = await runCode(d3b, 'AI failed', { refs });
  assert.equal(failed.json.code, 503);
  assert.equal(d3b.connections['Accepted?'].main[1][0].node, 'Send JSON', 'refused files are answered without calling Claude');
});

test('daily limits reset at midnight in Dhaka', () => {
  const store = {};
  const t = Date.UTC(2026, 11, 18, 17, 59); // 23:59 in Dhaka
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, true);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, false);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t + 2 * 60 * 1000).ok, true, 'new day in Dhaka');
});
