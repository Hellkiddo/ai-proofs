// Writes the five shop workflows, copying the functions from src/shop-logic.js into the Code nodes.
//   node build.js   →  workflows/*.json
// Settings come from settings.json if it exists (copy settings.example.json and fill it in),
// otherwise from settings.example.json. Import: n8n → Workflows → Import from file.
const fs = require('fs');
const path = require('path');
const L = require('./src/shop-logic');

const own = path.join(__dirname, 'settings.json');
const S = JSON.parse(fs.readFileSync(fs.existsSync(own) ? own : path.join(__dirname, 'settings.example.json'), 'utf8'));

const SHARED = ['dhaka', 'fmtDhaka', 'quiet', 'normPhone', 'maskPhone', 'clean', 'cleanId', 'amount', 'money', 'okLink', 'smsParts', 'sms', 'tg', 'reply', 'prune'];
const head = (...names) =>
  `// Settings: edit settings.json and run "node build.js", or change them here.\nconst S = ${JSON.stringify(S, null, 2)};\n` +
  `const HOUR = ${L.HOUR};\nconst DAY = ${L.DAY};\nconst EVENT_TYPES = ${JSON.stringify(L.EVENT_TYPES)};\n\n` +
  [...SHARED, ...names].map((n) => L[n].toString()).join('\n\n') + '\n\n' +
  `// Kept between runs of the active workflow (not when you press "Test workflow").\nconst sd = $getWorkflowStaticData('global');\nconst now = Date.now();\n`;

let n = 0;
let w = 0;
const node = (name, type, typeVersion, position, parameters, extra = {}) =>
  ({ parameters, id: `7d1a3c20-0000-4000-8000-${String(++n).padStart(12, '0')}`, name, type, typeVersion, position, ...extra });
const code = (name, position, jsCode, mode = 'runOnceForAllItems') => node(name, 'n8n-nodes-base.code', 2, position, { mode, jsCode });
const wid = () => `7d1a3c20-5b00-4c00-9000-${String(++w).padStart(12, '0')}`;

// Event webhooks from the shop: a shared secret in a header, answer sent by the workflow.
const hook = (name, position, p) => node(name, 'n8n-nodes-base.webhook', 2.1, position, {
  httpMethod: 'POST', path: p, authentication: 'headerAuth', responseMode: 'responseNode', options: {},
}, { webhookId: wid(), credentials: { httpHeaderAuth: { id: '', name: 'Shop webhook secret' } } });
const every = (name, position, interval) => node(name, 'n8n-nodes-base.scheduleTrigger', 1.2, position, { rule: { interval: [interval] } });
const answer = (name, position) => node(name, 'n8n-nodes-base.respondToWebhook', 1.5, position, {
  respondWith: 'json', responseBody: '={{ JSON.stringify($json.body) }}', options: { responseCode: '={{ $json.code }}' },
});
const outbox = (name, position) => code(name, position, 'return ($input.first().json.outbox || []).map((m) => ({ json: m }));');

// One send chain per workflow: SMS through the gateway, everything else to the owner's Telegram.
const sendChain = (x, y) => [
  node('SMS?', 'n8n-nodes-base.if', 2.2, [x, y], {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{ id: 'sms', leftValue: '={{ $json.channel }}', rightValue: 'sms', operator: { type: 'string', operation: 'equals' } }],
      combinator: 'and',
    },
    options: {},
  }),
  node('Send SMS', 'n8n-nodes-base.httpRequest', 4.2, [x + 240, y - 100], {
    method: 'POST', url: S.sms.url,
    authentication: 'genericCredentialType', genericAuthType: 'httpQueryAuth',
    sendBody: true, contentType: 'form-urlencoded',
    bodyParameters: { parameters: [
      { name: 'number', value: '={{ $json.to }}' },
      { name: 'senderid', value: S.sms.senderId },
      { name: 'type', value: 'text' },
      { name: 'message', value: '={{ $json.text }}' },
    ] },
    options: { timeout: 20000 },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 5000, onError: 'continueErrorOutput',
    credentials: { httpQueryAuth: { id: '', name: 'SMS gateway key' } },
  }),
  code('SMS failed', [x + 480, y - 20], `${head()}\n// The gateway refused or timed out twice: tell the owner so they can call instead.\n` +
    `const m = $('SMS?').item.json;\nreturn { json: tg('⚠️ SMS not sent to ' + maskPhone(m.to) + '. Please call. Message was:\\n' + m.text, S) };`, 'runOnceForEachItem'),
  node('Telegram', 'n8n-nodes-base.telegram', 1.2, [x + 720, y + 40], {
    chatId: '={{ $json.chatId }}', text: '={{ $json.text }}', additionalFields: { appendAttribution: false },
  }, { retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, credentials: { telegramApi: { id: '', name: 'Telegram bot' } } }),
];
const sendLinks = {
  'SMS?': { main: [[{ node: 'Send SMS', type: 'main', index: 0 }], [{ node: 'Telegram', type: 'main', index: 0 }]] },
  'Send SMS': { main: [[], [{ node: 'SMS failed', type: 'main', index: 0 }]] },
  'SMS failed': { main: [[{ node: 'Telegram', type: 'main', index: 0 }]] },
};
const to = (...names) => ({ main: [names.map((x) => ({ node: x, type: 'main', index: 0 }))] });

const flow = (name, nodes, connections, note) => ({
  name, nodes, connections, pinData: {},
  settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none', saveManualExecutions: true },
  meta: { templateCredsSetupCompleted: false, description: note },
});

// An event webhook: hook → logic → (answer + messages).
const eventPath = (hookName, p, logicName, call, y, extra = {}) => ({
  nodes: [hook(hookName, [0, y], p), code(logicName, [240, y], `${head(...call.fns)}\nreturn [{ json: ${call.expr} }];`), answer(`Answer ${hookName}`, [480, y - 60]), outbox(`Messages ${hookName}`, [480, y + 60])],
  links: { [hookName]: to(logicName), [logicName]: to(`Answer ${hookName}`, `Messages ${hookName}`), [`Messages ${hookName}`]: to('SMS?'), ...extra },
});
// A timer: schedule → logic that returns messages.
const timerPath = (timerName, interval, logicName, call, y) => ({
  nodes: [every(timerName, [0, y], interval), code(logicName, [240, y], `${head(...call.fns)}\nreturn ${call.expr}.map((m) => ({ json: m }));`)],
  links: { [timerName]: to(logicName), [logicName]: to('SMS?') },
});
const build = (name, paths, note) => flow(name,
  [...paths.flatMap((p) => p.nodes), ...sendChain(760, 0)],
  Object.assign({}, ...paths.map((p) => p.links), sendLinks), note);

const BODY = '$input.first().json.body';

// ---------- 1. COD order confirmation ----------
const confirmHook = node('Confirm link', 'n8n-nodes-base.webhook', 2.1, [0, 240], {
  httpMethod: 'GET', path: 'shop/confirm', authentication: 'none', responseMode: 'responseNode', options: { ignoreBots: true },
}, { webhookId: wid() });
const cod = build('Shop 1 · COD order confirmation', [
  {
    nodes: [
      hook('New order', [-240, -200], 'shop/order-created'),
      node('Make token', 'n8n-nodes-base.crypto', 1, [0, -200], { action: 'generate', dataPropertyName: 'token', encodingType: 'uuid' }),
      code('Save order + SMS', [240, -200], `${head('newOrder', 'codText')}\nconst j = $input.first().json;\nreturn [{ json: newOrder(j.body, j.token, sd, S, now) }];`),
      answer('Answer New order', [480, -260]), outbox('Messages New order', [480, -140]),
    ],
    links: { 'New order': to('Make token'), 'Make token': to('Save order + SMS'), 'Save order + SMS': to('Answer New order', 'Messages New order'), 'Messages New order': to('SMS?') },
  },
  {
    nodes: [
      confirmHook,
      code('Confirm page', [240, 240], `${head('confirmPage', 'stateHtml', 'page')}\nreturn [{ json: confirmPage($input.first().json.query, sd, S, now) }];`),
      node('Show page', 'n8n-nodes-base.respondToWebhook', 1.5, [480, 180], {
        respondWith: 'text', responseBody: '={{ $json.html }}',
        options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'X-Robots-Tag', value: 'noindex' }] } },
      }),
      outbox('Messages Confirm link', [480, 300]),
    ],
    links: { 'Confirm link': to('Confirm page'), 'Confirm page': to('Show page', 'Messages Confirm link'), 'Messages Confirm link': to('SMS?') },
  },
  timerPath('Every 30 minutes', { field: 'minutes', minutesInterval: 30 }, 'Remind + call list', { fns: ['codCheck', 'codText'], expr: 'codCheck(sd, S, now)' }, 480),
], 'New COD order → SMS with a confirm link → buyer taps Yes or No → owner told on Telegram. One reminder after a few hours, then a call list of orders nobody confirmed.');

// ---------- 2. Abandoned cart ----------
const cart = build('Shop 2 · Abandoned cart reminder', [
  eventPath('Checkout started', 'shop/checkout-started', 'Save cart', { fns: ['cartStarted'], expr: `cartStarted(${BODY}, sd, S, now)` }, -200),
  eventPath('Order placed', 'shop/order-placed', 'Mark ordered', { fns: ['cartOrdered'], expr: `cartOrdered(${BODY}, sd, S, now)` }, 120),
  timerPath('Every 15 minutes', { field: 'minutes', minutesInterval: 15 }, 'Send reminders', { fns: ['cartCheck'], expr: 'cartCheck(sd, S, now)' }, 400),
], 'Checkout started but no order after an hour → one SMS with the cart link. At most one per phone per week, never at night. Telegram says when a reminded cart turns into an order.');

// ---------- 3. Daily sales report ----------
const report = build('Shop 3 · Daily sales report', [
  eventPath('Order event', 'shop/order-event', 'Count it', { fns: ['orderEvent', 'emptyDay'], expr: `orderEvent(${BODY}, sd, S, now)` }, -100),
  timerPath('Every night', { field: 'days', daysInterval: 1, triggerAtHour: S.report.hour, triggerAtMinute: 0 }, 'Write report', { fns: ['salesReport', 'emptyDay'], expr: 'salesReport(sd, S, now)' }, 240),
], 'The shop sends created / delivered / returned / cancelled events. Every night Telegram gets orders, sales, returns, return rate and profit, compared with yesterday.');

// ---------- 4. Review request ----------
const review = build('Shop 4 · Review request', [
  eventPath('Order delivered', 'shop/order-delivered', 'Save delivery', { fns: ['delivered'], expr: `delivered(${BODY}, sd, S, now)` }, -200),
  eventPath('Order returned', 'shop/order-returned', 'Skip returned', { fns: ['returned'], expr: `returned(${BODY}, sd)` }, 120),
  timerPath('Every hour', { field: 'hours', hoursInterval: 1 }, 'Ask for reviews', { fns: ['reviewCheck'], expr: 'reviewCheck(sd, S, now)' }, 400),
], 'Two days after delivery the buyer gets one SMS with the review link. Never after a return, never twice to a phone in a month, never at night.');

// ---------- 5. Appointment reminders ----------
const booking = build('Shop 5 · Appointment reminders', [
  eventPath('New booking', 'book/new', 'Confirm booking', { fns: ['newBooking'], expr: `newBooking(${BODY}, sd, S, now)` }, -200),
  eventPath('Cancel booking', 'book/cancel', 'Cancel it', { fns: ['cancelBooking'], expr: `cancelBooking(${BODY}, sd, S)` }, 120),
  timerPath('Every 15 min', { field: 'minutes', minutesInterval: 15 }, 'Send reminders', { fns: ['bookingCheck'], expr: 'bookingCheck(sd, S, now)' }, 400),
], 'Booking → confirmation SMS at once and a Telegram note. Reminder the day before (if booked well ahead) and 2 hours before. Moving or cancelling sends an SMS too.');

const files = {
  'shop-1-cod-confirmation.json': cod,
  'shop-2-abandoned-cart.json': cart,
  'shop-3-daily-report.json': report,
  'shop-4-review-request.json': review,
  'shop-5-appointment-reminders.json': booking,
};
const out = path.join(__dirname, 'workflows');
fs.mkdirSync(out, { recursive: true });
for (const [f, wf] of Object.entries(files)) fs.writeFileSync(path.join(out, f), JSON.stringify(wf, null, 2) + '\n');
if (require.main === module) console.log('Wrote', Object.keys(files).join(', '));
module.exports = { files, S };
