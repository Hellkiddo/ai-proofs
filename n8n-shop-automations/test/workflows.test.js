// Runs the real Code-node scripts from the built workflows, with n8n's $input / $ / static data
// stubbed and the clock set by the test.
//   npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { files, S } = require('../build');
const L = require('../src/shop-logic');

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const H = L.HOUR;
const D = L.DAY;
// 19 Dec 2026, 2:00 PM in Dhaka.
const T0 = Date.parse('2026-12-19T14:00:00+06:00');

const nodeOf = (wf, name) => {
  const x = wf.nodes.find((y) => y.name === name);
  assert.ok(x, `node ${name} exists`);
  return x;
};

// Runs one Code node at time `now`. Returns the items it outputs, as plain json.
async function run(wf, name, { json = {}, refs = {}, store, now }) {
  const fn = new AsyncFunction('$input', '$', '$getWorkflowStaticData', nodeOf(wf, name).parameters.jsCode);
  const realNow = Date.now;
  Date.now = () => now;
  try {
    const $ = (ref) => ({ item: { json: refs[ref] }, first: () => ({ json: refs[ref] }) });
    const out = await fn({ first: () => ({ json }), item: { json } }, $, () => store);
    return (Array.isArray(out) ? out : [out]).map((i) => i.json);
  } finally {
    Date.now = realNow;
  }
}
// A webhook path: logic node output is one item { code, body, outbox }.
const hookRun = async (wf, name, body, store, now, extra = {}) => (await run(wf, name, { json: { body, ...extra }, store, now }))[0];

const smsTo = (out) => out.filter((m) => m.text.startsWith('🧪 SMS to'));
const alerts = (out) => out.filter((m) => !m.text.startsWith('🧪 SMS to'));

// ---------- shape ----------

test('every workflow is well formed and ships no secrets', () => {
  for (const [file, wf] of Object.entries(files)) {
    const names = new Set(wf.nodes.map((x) => x.name));
    assert.equal(names.size, wf.nodes.length, `${file}: node names are unique`);
    for (const [from, c] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), `${file}: ${from} exists`);
      for (const outs of c.main) for (const l of outs) assert.ok(names.has(l.node), `${file}: ${l.node} exists`);
    }
    for (const x of wf.nodes.filter((y) => y.type === 'n8n-nodes-base.code')) {
      assert.doesNotThrow(() => new AsyncFunction('$input', '$', '$getWorkflowStaticData', x.parameters.jsCode), `${file}: ${x.name} compiles`);
    }
    for (const x of wf.nodes.filter((y) => y.credentials)) {
      for (const c of Object.values(x.credentials)) assert.equal(c.id, '', `${file}: ${x.name} ships no credential`);
    }
    for (const x of wf.nodes.filter((y) => y.type === 'n8n-nodes-base.webhook' && y.parameters.httpMethod === 'POST')) {
      assert.equal(x.parameters.authentication, 'headerAuth', `${file}: ${x.name} needs the shop secret`);
    }
    const sms = nodeOf(wf, 'Send SMS');
    assert.equal(sms.onError, 'continueErrorOutput', `${file}: a failed SMS goes to the owner`);
    assert.deepEqual(wf.connections['Send SMS'].main[1], [{ node: 'SMS failed', type: 'main', index: 0 }]);
    assert.equal(wf.settings.saveDataSuccessExecution, 'none', `${file}: phone numbers are not kept in run history`);
  }
});

// ---------- shared helpers ----------

test('phone numbers, money, links and SMS length', () => {
  assert.equal(L.normPhone('01712-345456'), '8801712345456');
  assert.equal(L.normPhone('+8801712345456'), '8801712345456');
  assert.equal(L.normPhone('01212345456'), null, 'not a mobile prefix');
  assert.equal(L.normPhone('0171234545'), null, 'too short');
  assert.equal(L.maskPhone('8801712345456'), '017•••••456');
  assert.equal(L.amount('৳1,570'), 1570);
  assert.equal(L.amount('-5'), null);
  assert.equal(L.amount(''), null, 'missing is unknown, not zero');
  assert.equal(L.amount(undefined), null);
  assert.equal(L.okLink('https://gadgetbari.com/cart/9', 'https://www.gadgetbari.com'), 'https://gadgetbari.com/cart/9');
  assert.equal(L.okLink('https://evil.example/cart', S.shopUrl), null, 'no links to other sites in an SMS');
  assert.equal(L.okLink('http://gadgetbari.com/cart', S.shopUrl), null, 'https only');
  assert.equal(L.smsParts('a'.repeat(160)), 1);
  assert.equal(L.smsParts('a'.repeat(161)), 2);
  assert.equal(L.smsParts('অ'.repeat(70)), 1);
  assert.equal(L.smsParts('অ'.repeat(71)), 2);
  assert.equal(L.fmtDhaka(T0), '19 Dec, 2:00 PM');
  assert.equal(L.quiet(Date.parse('2026-12-19T22:00:00+06:00'), S), true);
  assert.equal(L.quiet(Date.parse('2026-12-19T08:59:00+06:00'), S), true);
  assert.equal(L.quiet(T0, S), false);
});

test('test mode sends every SMS to the owner instead of the customer', () => {
  const m = L.sms('8801712345456', 'hi', { ...S, testMode: true });
  assert.equal(m.channel, 'telegram');
  assert.match(m.text, /017•••••456/);
  assert.equal(L.sms('8801712345456', 'hi', { ...S, testMode: false }).channel, 'sms');
});

// ---------- 1. COD ----------

test('COD: new order gets one SMS with a confirm link, duplicates are ignored', async () => {
  const wf = files['shop-1-cod-confirmation.json'];
  const store = {};
  const order = { order_id: '1042', name: 'Rahim', phone: '01712345456', total: '1570' };
  const r = await hookRun(wf, 'Save order + SMS', order, store, T0, { token: 'tok-1' });
  assert.equal(r.code, 200);
  assert.equal(r.outbox.length, 1);
  assert.match(r.outbox[0].text, /please confirm order #1042 \(Tk 1,570, cash on delivery\): https:\/\/n8n\.example\.com\/webhook\/shop\/confirm\?o=1042&t=tok-1/);
  const sent = r.outbox[0].text.split('\n')[1];
  assert.equal(L.smsParts(sent), 1, 'the English SMS fits in one part');
  const again = await hookRun(wf, 'Save order + SMS', order, store, T0 + 1000, { token: 'tok-2' });
  assert.equal(again.body.duplicate, true);
  assert.equal(again.outbox.length, 0);
  assert.equal(store.orders['1042'].token, 'tok-1');
});

test('COD: bad input is refused, an order without a mobile number warns the owner', async () => {
  const wf = files['shop-1-cod-confirmation.json'];
  const store = {};
  assert.equal((await hookRun(wf, 'Save order + SMS', { name: 'x' }, store, T0, { token: 't' })).code, 400);
  const r = await hookRun(wf, 'Save order + SMS', { order_id: '7', total: 500, phone: '123' }, store, T0, { token: 't' });
  assert.equal(r.code, 200);
  assert.equal(smsTo(r.outbox).length, 0);
  assert.match(r.outbox[0].text, /no valid mobile number/);
});

test('COD: opening the link changes nothing, Yes confirms once and tells the owner', async () => {
  const wf = files['shop-1-cod-confirmation.json'];
  const store = {};
  await hookRun(wf, 'Save order + SMS', { order_id: '1042', name: 'Rahim', phone: '01712345456', total: 1570 }, store, T0, { token: 'tok-1' });
  const page = (query, now) => run(wf, 'Confirm page', { json: { query }, store, now }).then((o) => o[0]);

  const look = await page({ o: '1042', t: 'tok-1' }, T0 + H);
  assert.match(look.html, /Yes, send it/);
  assert.equal(look.outbox.length, 0);
  assert.equal(store.orders['1042'].state, 'waiting', 'a link preview does not confirm');

  const wrong = await page({ o: '1042', t: 'guess', a: 'yes' }, T0 + H);
  assert.match(wrong.html, /Link not valid/);
  assert.equal(store.orders['1042'].state, 'waiting');

  const yes = await page({ o: '1042', t: 'tok-1', a: 'yes' }, T0 + H);
  assert.match(yes.html, /Order confirmed/);
  assert.match(yes.outbox[0].text, /✅ Order #1042 · Tk 1,570 confirmed by Rahim \(017•••••456\)/);
  const twice = await page({ o: '1042', t: 'tok-1', a: 'no' }, T0 + 2 * H);
  assert.match(twice.html, /Order confirmed/, 'a later tap cannot flip the answer');
  assert.equal(twice.outbox.length, 0);
});

test('COD: page text is escaped', async () => {
  const wf = files['shop-1-cod-confirmation.json'];
  const store = {};
  await hookRun(wf, 'Save order + SMS', { order_id: '9', name: '<script>x</script>', phone: '01712345456', total: 10 }, store, T0, { token: 'a' });
  const out = await run(wf, 'Confirm page', { json: { query: { o: '9', t: 'a', a: 'yes' } }, store, now: T0 });
  assert.doesNotMatch(out[0].html, /<script>/);
});

test('COD: one reminder after 2 hours, then a call list after 6, nothing at night', async () => {
  const wf = files['shop-1-cod-confirmation.json'];
  const store = {};
  await hookRun(wf, 'Save order + SMS', { order_id: '1', name: 'A', phone: '01712345456', total: 100 }, store, T0, { token: 'x' });
  await hookRun(wf, 'Save order + SMS', { order_id: '2', name: 'B', phone: '01812345456', total: 200 }, store, T0, { token: 'y' });
  await run(wf, 'Confirm page', { json: { query: { o: '2', t: 'y', a: 'yes' } }, store, now: T0 + H });
  const tick = (now) => run(wf, 'Remind + call list', { store, now });

  assert.equal((await tick(T0 + H)).length, 0, 'too early');
  const r2 = await tick(T0 + 2 * H);
  assert.equal(smsTo(r2).length, 1, 'only the unconfirmed order is reminded');
  assert.match(r2[0].text, /order #1 /);
  assert.equal((await tick(T0 + 3 * H)).length, 0, 'only one reminder');
  const r6 = await tick(T0 + 6 * H);
  assert.equal(alerts(r6).length, 1);
  assert.match(r6[0].text, /call before shipping:\n#1 · A · 017•••••456 · Tk 100/);
  assert.equal((await tick(T0 + 7 * H)).length, 0, 'the call list is sent once');

  const night = {};
  const late = Date.parse('2026-12-19T20:30:00+06:00');
  await hookRun(wf, 'Save order + SMS', { order_id: '3', phone: '01712345456', total: 1 }, night, late, { token: 'z' });
  assert.equal(smsTo(await run(wf, 'Remind + call list', { store: night, now: late + 2 * H })).length, 0, 'no reminder at 10:30 PM');
  assert.equal(smsTo(await run(wf, 'Remind + call list', { store: night, now: Date.parse('2026-12-20T09:00:00+06:00') })).length, 1, 'sent in the morning');
});

// ---------- 2. Abandoned cart ----------

test('cart: one reminder after an hour, links only to the shop, win-back is reported', async () => {
  const wf = files['shop-2-abandoned-cart.json'];
  const store = {};
  const cart = { cart_id: 'c1', name: 'Rahim', phone: '01712345456', total: 2190, cart_url: 'https://gadgetbari.com/cart/c1' };
  assert.equal((await hookRun(wf, 'Save cart', { ...cart, cart_url: 'https://bit.ly/x' }, store, T0)).code, 400);
  assert.equal((await hookRun(wf, 'Save cart', cart, store, T0)).code, 200);
  const tick = (now) => run(wf, 'Send reminders', { store, now });
  assert.equal((await tick(T0 + 30 * 60 * 1000)).length, 0, 'not yet');
  const r = await tick(T0 + 61 * 60 * 1000);
  assert.equal(r.length, 1);
  assert.match(r[0].text, /you left items worth Tk 2,190 in your cart\. Finish your order: https:\/\/gadgetbari\.com\/cart\/c1/);
  assert.equal((await tick(T0 + 2 * H)).length, 0, 'once per cart');
  const back = await hookRun(wf, 'Mark ordered', { phone: '+8801712345456' }, store, T0 + 3 * H);
  assert.match(back.outbox[0].text, /🎉 Cart won back: Rahim ordered Tk 2,190/);
});

test('cart: ordered carts, night time and the weekly per-phone limit stop reminders', async () => {
  const wf = files['shop-2-abandoned-cart.json'];
  const store = {};
  const c = (id) => ({ cart_id: id, phone: '01712345456', total: 100, cart_url: `https://gadgetbari.com/c/${id}` });
  await hookRun(wf, 'Save cart', c('a'), store, T0);
  const placed = await hookRun(wf, 'Mark ordered', { cart_id: 'a' }, store, T0 + 10 * 60 * 1000);
  assert.equal(placed.outbox.length, 0, 'no win-back message when no reminder was sent');
  assert.equal((await run(wf, 'Send reminders', { store, now: T0 + 2 * H })).length, 0, 'already ordered');

  await hookRun(wf, 'Save cart', c('b'), store, T0);
  assert.equal((await run(wf, 'Send reminders', { store, now: T0 + 2 * H })).length, 1);
  await hookRun(wf, 'Save cart', c('c'), store, T0 + D);
  assert.equal((await run(wf, 'Send reminders', { store, now: T0 + D + 2 * H })).length, 0, 'same phone this week');

  const late = {};
  const nine = Date.parse('2026-12-19T21:30:00+06:00');
  await hookRun(wf, 'Save cart', c('d'), late, nine - 2 * H);
  assert.equal((await run(wf, 'Send reminders', { store: late, now: nine })).length, 0, 'never at night');
});

// ---------- 3. Daily report ----------

test('report: counts each event once and compares with yesterday', async () => {
  const wf = files['shop-3-daily-report.json'];
  const store = {};
  const ev = (body, now) => hookRun(wf, 'Count it', body, store, now);
  const y = T0 - D;
  await ev({ type: 'created', order_id: 'y1', total: 1000 }, y);
  await ev({ type: 'created', order_id: '1', total: 1490 }, T0);
  await ev({ type: 'created', order_id: '1', total: 1490 }, T0 + 1);
  await ev({ type: 'created', order_id: '2', total: 2190 }, T0);
  await ev({ type: 'delivered', order_id: 'y1', total: 1000, cost: 700 }, T0);
  await ev({ type: 'returned', order_id: 'r1', total: 500 }, T0);
  assert.equal((await ev({ type: 'paid', order_id: '3', total: 1 }, T0)).code, 400);

  const out = await run(wf, 'Write report', { store, now: Date.parse('2026-12-19T23:00:00+06:00') });
  assert.equal(out.length, 1);
  const t = out[0].text;
  assert.match(t, /📊 GadgetBari · 19 Dec/);
  assert.match(t, /Orders: 2 \(Tk 3,680\)  ▲ 268% vs yesterday/);
  assert.match(t, /Delivered: 1 \(Tk 1,000\)/);
  assert.match(t, /Returned: 1 · Cancelled: 0/);
  assert.match(t, /Return rate: 50%/);
  assert.match(t, /Profit on delivered: Tk 300/);
});

test('report: missing cost is said plainly, a quiet day says so', async () => {
  const wf = files['shop-3-daily-report.json'];
  const store = {};
  await hookRun(wf, 'Count it', { type: 'delivered', order_id: '1', total: 900 }, store, T0);
  const t = (await run(wf, 'Write report', { store, now: T0 + 9 * H }))[0].text;
  assert.match(t, /Send cost with delivered orders to see profit/);
  assert.doesNotMatch(t, /Profit on delivered/);
  const empty = (await run(wf, 'Write report', { store: {}, now: T0 }))[0].text;
  assert.match(empty, /No orders today/);
});

// ---------- 4. Review request ----------

test('review: asked once 2 days after delivery, never after a return or twice a month', async () => {
  const wf = files['shop-4-review-request.json'];
  const store = {};
  await hookRun(wf, 'Save delivery', { order_id: '1', name: 'Rahim Uddin', phone: '01712345456' }, store, T0);
  await hookRun(wf, 'Save delivery', { order_id: '2', phone: '01812345456' }, store, T0);
  await hookRun(wf, 'Skip returned', { order_id: '2' }, store, T0 + H);
  const tick = (now) => run(wf, 'Ask for reviews', { store, now });
  assert.equal((await tick(T0 + 47 * H)).length, 0, 'too early');
  const r = await tick(T0 + 48 * H);
  assert.equal(r.length, 1, 'the returned order is skipped');
  assert.match(r[0].text, /thanks for your order #1, Rahim! A short review helps us a lot: https:\/\/gadgetbari\.com\/review/);
  assert.equal((await tick(T0 + 49 * H)).length, 0);

  await hookRun(wf, 'Save delivery', { order_id: '3', phone: '01712345456' }, store, T0 + 5 * D);
  assert.equal((await tick(T0 + 7 * D)).length, 0, 'same phone within 30 days');
});

// ---------- 5. Bookings ----------

test('booking: confirmed at once, reminded the day before and 2 hours before', async () => {
  const wf = files['shop-5-appointment-reminders.json'];
  const store = {};
  const start = Date.parse('2026-12-21T16:30:00+06:00');
  const b = { booking_id: 'b1', name: 'Nadia', phone: '01712345456', service: 'Haircut', starts_at: '2026-12-21T16:30:00+06:00' };
  assert.equal((await hookRun(wf, 'Confirm booking', { ...b, starts_at: '2026-12-21T16:30:00' }, store, T0)).code, 400, 'time zone required');
  const r = await hookRun(wf, 'Confirm booking', b, store, T0);
  assert.match(smsTo(r.outbox)[0].text, /your Haircut is booked for 21 Dec, 4:30 PM/);
  assert.match(alerts(r.outbox)[0].text, /📅 New booking: Nadia · Haircut · 21 Dec, 4:30 PM/);

  const tick = (now) => run(wf, 'Send reminders', { store, now });
  assert.equal((await tick(start - 25 * H)).length, 0);
  const day = await tick(start - 24 * H);
  assert.match(day[0].text, /reminder, your Haircut is tomorrow at 4:30 PM/);
  assert.equal((await tick(start - 23 * H)).length, 0);
  const two = await tick(start - 2 * H);
  assert.match(two[0].text, /your Haircut is today at 4:30 PM, in 2 hours/);
  assert.equal((await tick(start - H)).length, 0);
});

test('booking: a late booking skips the day-before reminder, cancel and move send an SMS', async () => {
  const wf = files['shop-5-appointment-reminders.json'];
  const store = {};
  const start = T0 + 20 * H;
  await hookRun(wf, 'Confirm booking', { booking_id: 'x', phone: '01712345456', starts_at: new Date(start).toISOString() }, store, T0);
  assert.equal((await run(wf, 'Send reminders', { store, now: T0 + H })).length, 0, 'just confirmed, no day-before reminder');
  assert.equal((await run(wf, 'Send reminders', { store, now: start - 2 * H })).length, 1);

  const later = new Date(start + D).toISOString();
  const moved = await hookRun(wf, 'Confirm booking', { booking_id: 'x', phone: '01712345456', starts_at: later }, store, T0 + 2 * H);
  assert.equal(moved.body.moved, true);
  assert.match(smsTo(moved.outbox)[0].text, /moved to/);

  const c = await hookRun(wf, 'Cancel it', { booking_id: 'x' }, store, T0 + 3 * H);
  assert.match(smsTo(c.outbox)[0].text, /is cancelled/);
  assert.equal((await run(wf, 'Send reminders', { store, now: start + D - 2 * H })).length, 0, 'no reminders after cancelling');
});

// ---------- Bangla text ----------

test('Bangla messages when language is bn', () => {
  const bn = { ...S, language: 'bn', testMode: false };
  const r = L.newOrder({ order_id: '5', phone: '01712345456', total: 1570 }, 't', {}, bn, T0);
  assert.match(r.outbox[0].text, /অর্ডার #5 \(৳1,570\) কনফার্ম করুন/);
  const page = L.confirmPage({ o: '5', t: 't' }, { orders: { 5: { token: 't', state: 'waiting', total: 1570, phone: '8801712345456' } } }, bn, T0);
  assert.match(page.html, /হ্যাঁ, পাঠান/);
});
