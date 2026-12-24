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
      if (x.credentials.whatsAppApi) { // demo 5 also calls Meta, with n8n's own WhatsApp credential
        assert.equal(x.parameters.url, '=https://graph.facebook.com/v27.0/{{ $json.phoneId }}/messages');
        assert.equal(x.credentials.whatsAppApi.id, '', `${file}: no credential is shipped`);
        continue;
      }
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

const d4 = files['demo-4-telegram-receipt-bot.json'];
const receipt = (over = {}) => ({
  is_receipt: true, vendor_name: 'Rahman Store', date: '2026-12-01', currency: 'BDT',
  items: [{ description: 'Tea', quantity: 2, unit_price: 200, line_total: 400 }, { description: 'Sugar', quantity: 1, unit_price: 140, line_total: 140 }],
  total_amount: 540, notes: '', category: 'Food & groceries', tax: 0, discount: 0, other_charges: 0, ...over,
});
const readReceipt = async (data, store, name = 'bill.png') =>
  (await runCode(d3b, 'Read receipt', { json: claudeText(JSON.stringify(data)), refs: { 'Check, limit, build request': { json: { name } } }, store })).json.body;

test('demo 3b: the arithmetic check finds wrong totals and lines, and accepts tax, discount, delivery and rounding', async () => {
  const check = async (over) => (await readReceipt(receipt(over), {})).data.check;
  assert.deepEqual(await check({}), { sum_ok: true, expected: 540, lines: [] });
  assert.deepEqual(await check({ total_amount: 640 }), { sum_ok: false, expected: 540, lines: [] });
  assert.equal((await check({ tax: 81, total_amount: 621 })).sum_ok, true, 'tax added on top');
  assert.equal((await check({ tax: 70, total_amount: 540 })).sum_ok, true, 'tax already inside the prices');
  assert.equal((await check({ discount: 40, other_charges: 60, total_amount: 560 })).sum_ok, true);
  assert.equal((await check({ discount: -40, total_amount: 500 })).sum_ok, true, 'a discount written as a negative number');
  assert.equal((await check({ total_amount: 540.6 })).sum_ok, true, 'rounded to the taka');
  assert.equal((await check({ total_amount: 545 })).sum_ok, false, 'five taka off is reported');
  assert.equal((await check({ currency: 'USD', items: [{ description: 'Pen', quantity: 1, unit_price: 3.5, line_total: 3.5 }], total_amount: 4.5 })).sum_ok, false);
  assert.equal((await check({ total_amount: 0 })).sum_ok, null, 'nothing to compare');
  assert.equal((await check({ items: [] })).sum_ok, null);
  const line = await check({ items: [{ description: 'Tea', quantity: 2, unit_price: 200, line_total: 540 }] });
  assert.deepEqual(line.lines, [{ line: 0, expected: 400 }]);
});

test('demo 3b: asks for the kind of expense; an unknown kind becomes Other', async () => {
  const b64 = Buffer.from('%PDF-1.4').toString('base64');
  const req = (await runCode(d3b, 'Check, limit, build request', { json: { headers: {}, body: { name: 'a.pdf', mime: 'application/pdf', file_b64: b64 } }, store: {} })).json.request;
  const schema = req.output_config.format.schema;
  assert.deepEqual(schema.properties.category.enum, L.EXPENSE_KINDS);
  for (const k of schema.required) assert.ok(schema.properties[k], k);
  assert.equal(Object.keys(schema.properties).length, schema.required.length, 'strict schemas need every field required');
  assert.equal((await readReceipt(receipt(), {})).data.category, 'Food & groceries');
  assert.equal((await readReceipt(receipt({ category: 'Bribes' }), {})).data.category, 'Other');
  assert.equal(L.INVOICE_SCHEMA.properties.category, undefined, 'demo 3 keeps its own schema');
});

test('SHA-256 and HMAC match the standard implementation', () => {
  const crypto = require('node:crypto');
  for (const t of ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'বাংলা '.repeat(300)]) {
    assert.equal(Buffer.from(L.sha256(Buffer.from(t))).toString('hex'), crypto.createHash('sha256').update(t).digest('hex'));
    assert.equal(L.hmacHex('secret-key', t), crypto.createHmac('sha256', 'secret-key').update(t).digest('hex'));
  }
});

const mailBody = (receipts, over = {}) => ({ headers: { 'x-forwarded-for': '203.0.113.7' }, body: { email: 'Buyer@Shop.com', lang: 'en', receipts, ...over } });
// What a browser sends back: the same reply, after a trip through JSON.
const kept = (b) => JSON.parse(JSON.stringify({ name: b.name, data: b.data, seal: b.seal }));

test('demo 3b: the sheet is emailed as a CSV only for data this workflow read and sealed', async () => {
  const store = {};
  const r = kept(await readReceipt(receipt({ vendor_name: 'চায়ের দোকান' }), store));
  const ok = await runCode(d3b, 'Check seal, make CSV', { json: mailBody([r]), store });
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.to, 'buyer@shop.com');
  const csv = Buffer.from(ok.binary.sheet.data, 'base64').toString('utf8');
  assert.equal(ok.binary.sheet.fileName, 'receipts.csv');
  assert.ok(csv.startsWith('\ufeff"File","Date","Vendor"'), 'Excel needs the mark at the start to read Bangla');
  assert.match(csv, /"bill\.png","2026-12-01","চায়ের দোকান","Tea","2","200","400","BDT","Food & groceries"/);
  assert.equal(csv.split('\r\n').length, 3);
  const refuse = async (list, why, over) => {
    const out = await runCode(d3b, 'Check seal, make CSV', { json: mailBody(list, over), store });
    assert.equal(out.json.ok, false, why);
    assert.equal(out.json.code, 400, why);
    assert.equal(out.binary, undefined, why);
  };
  const forged = kept(r); forged.data.vendor_name = 'Click evil.com';
  await refuse([forged], 'changed data');
  await refuse([{ ...r, name: 'other.png' }], 'changed file name');
  await refuse([{ name: r.name, data: r.data }], 'no seal');
  await refuse([r, forged], 'one bad receipt spoils the batch');
  await refuse([], 'nothing to send');
  await refuse([{ ...r, seal: r.seal.replace(/^\d{13}/, (t) => String(Number(t) + 1000)) }], 'a later expiry');
  for (const email of ['', 'a@b', 'a@b.com,c@d.com', 'a@b.com\nBcc: x@y.com', '"x"<a@b.com>']) await refuse([r], `email ${email}`, { email });
  const other = await runCode(d3b, 'Check seal, make CSV', { json: mailBody([r]), store: {} });
  assert.equal(other.json.ok, false, 'another server has another secret');
  assert.equal(L.sealOk(store.seal, r, Date.now() + 61 * 60000), false, 'the seal runs out after an hour');
  assert.doesNotMatch(JSON.stringify(store), /buyer@shop\.com|Tea|203\.0\.113\.7/, 'no email, receipt or address is kept');
});

test('demo 3b: sheet emails stop at 3 per address, 6 per network and 50 a day', async () => {
  const store = {};
  const r = kept(await readReceipt(receipt(), store));
  const send = async (email, ip) => (await runCode(d3b, 'Check seal, make CSV', { json: { ...mailBody([r], { email }), headers: { 'x-forwarded-for': ip } }, store })).json;
  for (let i = 0; i < 3; i++) assert.equal((await send('a@b.com', '198.51.100.1')).ok, true);
  assert.equal((await send('A@b.com', '198.51.100.2')).code, 429, 'same address from elsewhere');
  for (let i = 0; i < 3; i++) assert.equal((await send(`n${i}@b.com`, '198.51.100.1')).ok, true);
  assert.equal((await send('new@b.com', '198.51.100.1')).code, 429, 'seventh from one network');
  for (let i = 0; i < 44; i++) assert.equal((await send(`d${i}@b.com`, `192.0.2.${i}`)).ok, true);
  assert.equal((await send('late@b.com', '192.0.2.200')).code, 429, 'the day is full');
});

test('demo 3b: the email escapes receipt text, drops links, and the CSV cannot run formulas', async () => {
  const store = {};
  const bad = kept(await readReceipt(receipt({ vendor_name: '<b>Shop</b> https://evil.example/x win.evil.com', total_amount: 999, items: [{ description: '=HYPERLINK("http://x","y")', quantity: 1, unit_price: 540, line_total: 540 }] }), store, '+cmd.png'));
  const out = await runCode(d3b, 'Check seal, make CSV', { json: mailBody([bad]), store });
  assert.doesNotMatch(out.json.html, /<b>Shop|evil/);
  assert.match(out.json.html, /&lt;b&gt;Shop/);
  assert.match(out.json.text, /does not add up/);
  const csv = Buffer.from(out.binary.sheet.data, 'base64').toString('utf8');
  assert.match(csv, /"'=HYPERLINK\(""http/);
  assert.match(csv, /"'\+cmd\.png"/);
  const bn = await runCode(d3b, 'Check seal, make CSV', { json: mailBody([bad], { lang: 'bn' }), store });
  assert.match(bn.json.subject, /আপনার রিসিটের শিট/);
});

test('demo 3b: the page hears whether the email really went; no address or password is shipped', async () => {
  const n = nodeOf(d3b, 'Email the sheet');
  assert.equal(n.parameters.fromEmail, EMAIL_FROM_PLACEHOLDER);
  assert.equal(n.parameters.options.fileAttachments, 'sheet', 'a regular file, not an inline picture');
  assert.equal(n.credentials.smtp.id, '');
  assert.deepEqual(d3b.connections['Email the sheet'].main.map((o) => o[0].node), ['Sent', 'Not sent']);
  assert.equal((await runCode(d3b, 'Sent')).json.code, 200);
  assert.equal((await runCode(d3b, 'Not sent')).json.code, 502);
  const hook = nodeOf(d3b, 'Sheet by email (POST)');
  assert.equal(hook.parameters.path, 'receipt-email');
  assert.equal(hook.parameters.options.allowedOrigins, nodeOf(d3b, 'Receipt from website (POST)').parameters.options.allowedOrigins);
});

test('demo 3b: each new email alerts Telegram once a day, without the address, after the visitor is served', async () => {
  const store = {};
  const r = kept(await readReceipt(receipt(), store));
  const send = async (list, email) => (await runCode(d3b, 'Check seal, make CSV', { json: { ...mailBody(list, { email }), headers: { 'x-forwarded-for': `ip-${email}` } }, store })).json;
  const first = await send([r, r], 'a@b.com');
  assert.equal(first.alert, true);
  assert.equal(first.alertText, '🧾 New lead: receipt reader\n2 receipts read. The email address is in your inbox.');
  assert.equal((await send([r], 'a@b.com')).alert, false, 'the same person does not alert twice');
  assert.equal((await send([{ ...r, name: 'x' }], 'c@d.com')).alert, false, 'refused data never alerts');
  for (let i = 0; i < 19; i++) assert.equal((await send([r], `n${i}@b.com`)).alert, true);
  const late = await send([r], 'late@b.com');
  assert.deepEqual([late.alert, late.ok], [false, true], 'over 20 a day: no alert, the sheet still goes');
  const full = { ...store, alerts: {}, mail: { day: L.dhakaDay(Date.now()), total: 50, keys: {} } };
  const o = (await runCode(d3b, 'Check seal, make CSV', { json: mailBody([r]), store: full })).json;
  assert.deepEqual([o.ok, o.alert], [false, true], 'the owner hears about the lead even when the sheet cannot go');
  const n = nodeOf(d3b, 'Telegram: receipt lead');
  assert.equal(n.parameters.chatId, TELEGRAM_CHAT_PLACEHOLDER);
  assert.equal(n.credentials.telegramApi.id, '');
  assert.equal(n.onError, 'continueRegularOutput', 'a Telegram failure breaks nothing');
  assert.deepEqual(d3b.connections['Check seal, make CSV'].main[0].map((l) => l.node), ['May send?', 'Alert the owner?']);
  assert.ok(nodeOf(d3b, 'Alert the owner?').position[1] > nodeOf(d3b, 'May send?').position[1], 'n8n runs the higher branch first');
});

const tg = (message, id = 777) => ({ message: { chat: { id, type: 'private' }, from: { id, first_name: 'Rafi', username: 'rafi_shop' }, ...message } });

test('demo 4: photos and PDFs are read, other messages get help, groups and bots get nothing', async () => {
  const run = async (json, store = {}) => (await runCode(d4, 'Check + limit', { json, store })).json;
  const photo = await run(tg({ photo: [{ file_id: 'small', file_size: 10 }, { file_id: 'large', file_size: 90000 }] }));
  assert.equal(photo.read, true);
  assert.equal(photo.file_id, 'large');
  assert.equal(photo.up.kind, 'image');
  assert.equal((await run(tg({ document: { file_id: 'p', mime_type: 'application/pdf', file_size: 9 } }))).up.kind, 'document');
  const start = await run(tg({ text: '/start' }));
  assert.deepEqual([start.read, start.say, start.text], [false, true, L.TG_HELLO]);
  assert.match(L.TG_HELLO, /Telegram name goes to Abdur/);
  assert.match((await run(tg({ document: { file_id: 'z', mime_type: 'application/zip', file_size: 9 } }))).text, /photo or a PDF/);
  assert.match((await run(tg({ document: { file_id: 'z', mime_type: 'application/pdf', file_size: 6e6 } }))).text, /5 MB/);
  for (const j of [{}, { message: { chat: { id: -5, type: 'group' }, from: {}, text: 'hi' } }, tg({ from: { is_bot: true }, text: 'hi' })]) {
    const none = await run(j);
    assert.deepEqual([none.read, none.say], [false, false]);
  }
});

test('demo 4: 5 receipts per person and 40 a day; help texts use no quota', async () => {
  const store = {};
  const send = async (id) => (await runCode(d4, 'Check + limit', { json: tg({ photo: [{ file_id: 'f', file_size: 9 }] }, id), store })).json;
  await runCode(d4, 'Check + limit', { json: tg({ text: 'hello' }, 1), store });
  const first = await send(1);
  assert.equal(first.first, true);
  for (let i = 0; i < 4; i++) { const r = await send(1); assert.equal(r.read, true); assert.equal(r.first, false); }
  assert.match((await send(1)).text, /5 receipts a day/);
  for (let i = 0; i < 35; i++) assert.equal((await send(100 + i)).read, true);
  assert.match((await send(999)).text, /demo limit is used up/);
});

test('demo 4: the answer shows items, kind and check, notices a repeat, and escapes everything', async () => {
  const store = {};
  const refs = { 'Check + limit': { json: { chat: '777', first: true, who: { chat: '777', name: '<i>Rafi</i>', username: 'rafi_shop' } } } };
  const run = async (over) => (await runCode(d4, 'Write the answer', { json: claudeText(JSON.stringify(receipt(over))), refs, store })).json;
  const a = await run({ vendor_name: 'A & <b>B</b>' });
  assert.equal(a.chat, '777');
  assert.match(a.text, /<b>A &amp; &lt;b&gt;B&lt;\/b&gt;<\/b>/);
  assert.match(a.text, /1\. Tea: 2 × 200 = 400/);
  assert.match(a.text, /Total: 540 BDT/);
  assert.match(a.text, /Food &amp; groceries/);
  assert.match(a.text, /✅ The items add up/);
  assert.doesNotMatch(a.text, /sent this receipt before/);
  assert.equal(a.owner, '🧾 Receipt bot: &lt;i&gt;Rafi&lt;/i&gt; (@rafi_shop) sent a receipt.');
  assert.match((await run({ vendor_name: 'A & <b>B</b>' })).text, /sent this receipt before/);
  const wrong = await run({ total_amount: 640 });
  assert.match(wrong.text, /items come to 540, the receipt says 640/);
  assert.doesNotMatch(wrong.text, /✅/);
  assert.match((await run({ is_receipt: false })).text, /not look like a receipt/);
  assert.match((await runCode(d4, 'Write the answer', { json: claudeText('nope'), refs, store })).json.text, /could not read/);
  assert.doesNotMatch(JSON.stringify(store), /777|Rafi|Tea|540/, 'only hashes are kept');
  const long = await run({ items: Array.from({ length: 100 }, (_, i) => ({ description: '<'.repeat(200) + i, quantity: 1, unit_price: 1, line_total: 1 })) });
  assert.ok(long.text.length <= 4096, 'fits in one Telegram message');
  assert.equal((long.text.match(/<b>/g) || []).length, (long.text.match(/<\/b>/g) || []).length, 'no tag is cut in half');
  assert.doesNotMatch(long.text, /&[a-z]{0,3}$|<a [^>]*$/);
});

test('demo 4: ships no token or chat id, and every dead end answers', () => {
  for (const n of d4.nodes.filter((x) => x.credentials && x.credentials.telegramApi)) assert.equal(n.credentials.telegramApi.id, '', n.name);
  assert.equal(nodeOf(d4, 'Tell the owner').parameters.chatId, TELEGRAM_CHAT_PLACEHOLDER);
  assert.equal(nodeOf(d4, 'Answer').parameters.additionalFields.parse_mode, 'HTML');
  assert.doesNotMatch(JSON.stringify(d4), /\d{8,10}:[A-Za-z0-9_-]{30,}/);
  assert.equal(d4.connections['Get the file'].main[1][0].node, 'Failed');
  assert.equal(d4.connections['Read with Claude'].main[1][0].node, 'Failed');
  assert.equal(d4.connections.Failed.main[0][0].node, 'Answer');
});

// ---------- demo 5 ----------
const d5 = files['demo-5-whatsapp-booking-bot.json'];
const CLINIC = require('../src/clinic.json');
const PHONE = '971500000001';
let wamid = 0;
// What the WhatsApp Trigger hands on: one change of Meta's webhook, plus its field.
const wa = (message, over = {}) => ({
  field: 'messages', messaging_product: 'whatsapp', metadata: { phone_number_id: '1112223334' },
  contacts: [{ profile: { name: 'Sara <b>' }, wa_id: PHONE, user_id: 'AE.123' }],
  messages: [{ from: PHONE, from_user_id: 'AE.123', id: `wamid.${++wamid}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', ...message }], ...over,
});
const split = (json) => L.splitWhatsApp(json, Date.now());
const person = (n, text = 'hi') => ({ id: `wamid.${++wamid}`, phoneId: '1112223334', phone: String(971500000000 + n), user: '', key: `k${n}`, name: 'P', text });
const check = (json, store) => runCode(d5, 'Check + limit', { json, store }).then((r) => r.json);
const ai = (o) => claudeText(JSON.stringify({ reply: 'ok', lang: 'en', action: 'none', service: '', date: '', time: '', name: '', ...o }));
const book = (asked, reply, store) => runCode(d5, 'Check + book', { json: reply, refs: { 'Check + limit': { json: asked } }, store }).then((r) => r.json);
const firstFree = (store = {}) => { const d = L.freeSlots(CLINIC, store.bookings || [], Date.now())[1]; return { date: d.date, times: d.times }; };

test('demo 5: reads text messages and button presses; statuses, groups, reactions and old messages give nothing', async () => {
  const [m] = split(wa({ text: { body: '  Hello\n there ' } }));
  assert.deepEqual([m.text, m.phone, m.phoneId, m.name], ['Hello there', PHONE, '1112223334', 'Sara <b>']);
  assert.equal(split(wa({ type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }))[0].text, 'Yes');
  assert.equal(split(wa({ type: 'image', image: {} }))[0].text, '', 'a photo is passed on without text');
  assert.deepEqual(split({ field: 'messages', metadata: { phone_number_id: '1' }, statuses: [{ status: 'read' }] }), []);
  assert.deepEqual(split(wa({ group_id: 'g', text: { body: 'x' } })), []);
  assert.deepEqual(split(wa({ type: 'reaction' })), []);
  assert.deepEqual(split(wa({ text: { body: 'x' }, timestamp: String(Math.floor(Date.now() / 1000) - 7200) })), []);
  assert.deepEqual(split(null), []);
  const two = wa({ text: { body: 'a' } });
  two.messages.push({ ...two.messages[0], id: 'wamid.other', from: '971500000002', from_user_id: 'AE.2' });
  const items = await new AsyncFunction('$input', nodeOf(d5, 'One item per message').parameters.jsCode)({ all: () => [{ json: two }] });
  assert.equal(items.length, 2);
  assert.notEqual(items[0].json.key, items[1].json.key);
});

test('demo 5: somebody who hides the number is answered through the user id', () => {
  const [m] = split(wa({ from: undefined, text: { body: 'hi' } }));
  const body = L.whatsAppBody(m, 'x');
  assert.equal(body.recipient, 'AE.123');
  assert.equal('to' in body, false);
  assert.equal(L.whatsAppBody(person(1), 'x').to, '971500000001');
});

test('demo 5: the same message twice is answered once; photos get a hint without the AI', async () => {
  const store = {};
  const p = person(1);
  assert.equal((await check(p, store)).ask, true);
  const again = await check(p, store);
  assert.deepEqual([again.ask, again.say], [false, false]);
  const photo = await check(person(1, ''), store);
  assert.deepEqual([photo.ask, photo.say], [false, true]);
  assert.match(photo.body.text.body, /as text/);
});

test('demo 5: 15 messages per person, 60 a day, 900 sent a month; the limit is said once', async () => {
  const store = {};
  for (let i = 0; i < 15; i++) assert.equal((await check(person(1), store)).ask, true);
  assert.match((await check(person(1), store)).body.text.body, /limit is used up/);
  assert.equal((await check(person(1), store)).say, false, 'then quiet');
  for (let i = 0; i < 45; i++) assert.equal((await check(person(100 + i), store)).ask, true);
  assert.equal((await check(person(999), store)).ask, false);
  const full = {};
  await check(person(1), full);
  full.month.sent = 900;
  const over = await check(person(2), full);
  assert.deepEqual([over.ask, over.say], [false, false]);
});

test('demo 5: free times follow opening hours, notice and bookings', () => {
  const monday = Date.UTC(2026, 11, 28, 5, 40); // 09:40 in Dubai
  const days = L.freeSlots(CLINIC, [{ date: '2026-12-28', time: '11:00' }], monday);
  assert.equal(days[0].date, '2026-12-28');
  assert.deepEqual(days[0].times.slice(0, 3), ['11:30', '12:00', '12:30'], '10:00 and 10:30 are too soon, 11:00 is taken');
  assert.equal(days[0].times.at(-1), '17:30');
  assert.equal(days.some((d) => d.date === '2027-01-03'), false, 'closed on Sunday');
  assert.equal(days.find((d) => d.date === '2027-01-01').times[0], '14:00', 'Friday opens later');
  assert.equal(L.freeSlots(CLINIC, [], Date.UTC(2026, 11, 28, 21, 0))[0].date, '2026-12-29', 'after midnight in Dubai it is the next day');
});

test('demo 5: the AI gets the free times and the clinic facts, not the phone number or WhatsApp name', async () => {
  const asked = await check(split(wa({ text: { body: 'Can I come Monday?' } }))[0], {});
  const sent = JSON.stringify(asked.request);
  assert.match(sent, /Free times:/);
  assert.match(sent, /AED 250/);
  assert.doesNotMatch(sent, /971500000001|Sara|AE\.123/);
  assert.equal(asked.request.model, 'claude-haiku-5-5');
});

test('demo 5: books, tells the owner, writes the calendar event, and the time is gone for others', async () => {
  const store = {};
  const { date, times } = firstFree();
  const asked = await check(person(1, 'yes'), store);
  const r = await book(asked, ai({ action: 'book', service: 'cleaning', date, time: times[0], name: 'Sara Khan' }), store);
  assert.match(r.body.text.body, /^✅ Booked \(demo\)\nTeeth cleaning, AED 250/);
  assert.match(r.body.text.body, /made-up clinic, no real appointments/, 'the first answer says what this is');
  assert.equal(r.add, true);
  assert.equal(r.remove, false);
  assert.equal(r.event.start, `${date}T${times[0]}:00+04:00`);
  assert.equal(Date.parse(r.event.end) - Date.parse(r.event.start), 30 * 60000);
  assert.match(r.event.id, /^[0-9a-v]{5,}$/, 'an id Google Calendar accepts');
  assert.match(r.owner, /booked Teeth cleaning/);
  const other = await check(person(2, 'yes'), store);
  const no = await book(other, ai({ action: 'book', service: 'checkup', date, time: times[0], name: 'Omar' }), store);
  assert.match(no.body.text.body, /^Sorry, that time is not free\.\nFree times:\n• /);
  assert.equal(no.add, false);
  assert.equal(store.bookings.length, 1);
});

test('demo 5: booking again moves the appointment, cancel removes it, and nothing is kept twice', async () => {
  const store = {};
  const { date, times } = firstFree();
  const one = await book(await check(person(1), store), ai({ action: 'book', service: 'checkup', date, time: times[0], name: 'Sara' }), store);
  const moved = await book(await check(person(1), store), ai({ action: 'book', service: 'checkup', date, time: times[1], name: 'Sara' }), store);
  assert.match(moved.body.text.body, /^✅ Moved/);
  assert.equal(moved.remove_id, one.event.id);
  assert.notEqual(moved.event.id, one.event.id);
  assert.equal(store.bookings.length, 1);
  const same = await book(await check(person(1), store), ai({ action: 'book', service: 'checkup', date, time: times[1], name: 'Sara' }), store);
  assert.match(same.body.text.body, /already have this/);
  assert.equal(same.add, false);
  const gone = await book(await check(person(1), store), ai({ action: 'cancel' }), store);
  assert.match(gone.body.text.body, /^Cancelled: Check-up/);
  assert.equal(gone.remove_id, moved.event.id);
  assert.equal(store.bookings.length, 0);
  assert.match((await book(await check(person(1), store), ai({ action: 'cancel' }), store)).body.text.body, /no appointment/);
});

test('demo 5: the sheet gets a line per booking; moving and cancelling change its status and keep the name', async () => {
  const store = {};
  const { date, times } = firstFree();
  const lines = async (r) => (await new AsyncFunction('$input', nodeOf(d5, 'Lines for the sheet').parameters.jsCode)({ all: () => [{ json: r }] })).map((x) => x.json);
  const want = (time, o = {}) => ai({ action: 'book', service: 'cleaning', date, time, name: '=HYPERLINK("x")', ...o });
  const one = await book(await check(person(1), store), want(times[0]), store);
  const [first, ...none] = await lines(one);
  assert.equal(none.length, 0);
  assert.deepEqual(Object.keys(first), ['Booking ID', 'Status', 'Date', 'Time', 'Service', 'Price', 'Name', 'WhatsApp', 'Updated']);
  assert.deepEqual([first['Booking ID'], first.Status, first.Date, first.Time, first.Service, first.Price, first.WhatsApp],
    [one.event.id, 'Booked', date, times[0], 'Teeth cleaning', 'AED 250', '+971500000001']);
  assert.match(first.Updated, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);

  const moved = await book(await check(person(1), store), want(times[1]), store);
  const two = await lines(moved);
  assert.deepEqual(two.map((r) => [r['Booking ID'], r.Status, r.Time]), [[one.event.id, 'Moved', times[0]], [moved.event.id, 'Booked', times[1]]]);
  assert.equal('Name' in two[0], false, 'the name in the sheet is left alone');

  const gone = await lines(await book(await check(person(1), store), ai({ action: 'cancel' }), store));
  assert.deepEqual(gone.map((r) => [r['Booking ID'], r.Status, 'Name' in r]), [[moved.event.id, 'Cancelled', false]]);

  for (const nothing of [ai({}), ai({ action: 'handoff' }), ai({ action: 'cancel' }), want('03:00'), claudeText('broken')]) {
    assert.deepEqual(await lines(await book(await check(person(1), store), nothing, store)), []);
  }
  const p = nodeOf(d5, 'Write to sheet').parameters;
  assert.equal(p.options.cellFormat, 'RAW', 'typed text never runs as a formula');
  assert.deepEqual(p.columns.matchingColumns, ['Booking ID']);
  assert.equal(p.documentId.value, 'PASTE_YOUR_GOOGLE_SHEET_URL', 'no sheet address is shipped');
});

test('demo 5: what the AI asks for is checked: closed day, past, unknown service, no name', async () => {
  const store = {};
  const { date, times } = firstFree();
  for (const bad of [{ date: '2020-01-06', time: '10:00' }, { date, time: '03:00' }, { date: 'soon', time: 'x' }, { service: 'surgery' }, { name: '' }]) {
    const r = await book(await check(person(1), store), ai({ action: 'book', service: 'checkup', date, time: times[0], name: 'Sara', ...bad }), store);
    assert.equal(r.add, false, JSON.stringify(bad));
    assert.doesNotMatch(r.body.text.body, /✅/);
  }
  assert.equal(store.bookings.length, 0);
});

test('demo 5: Arabic gets an Arabic confirmation', async () => {
  const store = {};
  const { date, times } = firstFree();
  const r = await book(await check(person(1), store), ai({ lang: 'ar', action: 'book', service: 'cleaning', date, time: times[0], name: 'سارة' }), store);
  assert.match(r.body.text.body, /تم حجز موعدك/);
  assert.match(r.body.text.body, /تنظيف الأسنان/);
});

test('demo 5: remembers the chat, hands over to a person, and answers when Claude fails', async () => {
  const store = {};
  const a = await check(person(1, 'How much is cleaning?'), store);
  await book(a, ai({ reply: 'AED 250.' }), store);
  const b = await check(person(1, 'I want a person'), store);
  assert.deepEqual(b.request.messages.map((m) => m.content), ['How much is cleaning?', 'AED 250.', 'I want a person']);
  const h = await book(b, ai({ reply: 'I told the staff.', action: 'handoff' }), store);
  assert.match(h.owner, /asks for a person/);
  assert.equal(h.body.text.body, 'I told the staff.');
  const c = await check(person(1, 'x'), store);
  for (const broken of [{ error: 'timeout' }, claudeText('not json'), claudeText('', 'refusal')]) {
    const r = await book(c, broken, store);
    assert.match(r.body.text.body, /can't answer right now/);
    assert.equal(r.tell, false);
  }
});

test('demo 5: the owner note escapes the WhatsApp name', () => {
  const note = L.clinicOwnerNote({ name: '<b>x', phone: PHONE }, true, '');
  assert.match(note, /&lt;b&gt;x \(\+971500000001\) started a chat/);
  assert.equal(L.clinicOwnerNote({ name: 'x', phone: PHONE }, false, ''), '');
});

test('demo 5: ships no token, app secret or chat id; calendar and Telegram cannot stop the answer', () => {
  for (const n of d5.nodes.filter((x) => x.credentials)) for (const c of Object.values(n.credentials)) assert.equal(c.id, '', n.name);
  assert.equal(nodeOf(d5, 'Tell the owner').parameters.chatId, TELEGRAM_CHAT_PLACEHOLDER);
  for (const n of ['Show typing', 'Remove from calendar', 'Add to calendar', 'Tell the owner', 'Write to sheet']) assert.equal(nodeOf(d5, n).onError, 'continueRegularOutput', n);
  assert.equal(d5.connections['Check + book'].main[0][0].node, 'Send reply', 'the patient is answered first');
  assert.equal(d5.connections['Ask Claude'].main[1][0].node, 'Check + book', 'a failed AI call still answers');
  assert.doesNotMatch(JSON.stringify(d5), /EAA[A-Za-z0-9]{20,}/);
});

test('daily limits reset at midnight in Dhaka', () => {
  const store = {};
  const t = Date.UTC(2026, 11, 18, 17, 59); // 23:59 in Dhaka
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, true);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t).ok, false);
  assert.equal(L.takeQuota(store, 'k', { perKey: 1, perDay: 10 }, t + 2 * 60 * 1000).ok, true, 'new day in Dhaka');
});

// Found on a real phone: an English question got "Teeth cleaning (Arabic name) is AED 250".
test('clinic bot: told to use one language per message, also in the built workflow', () => {
  const rule = 'Use one language per message';
  assert.ok(L.clinicSystem(require('../src/clinic.json')).includes(rule));
  const wf = require('../workflows/demo-5-whatsapp-booking-bot.json');
  assert.ok(wf.nodes.find((n) => n.name === 'Check + limit').parameters.jsCode.includes(rule));
});
