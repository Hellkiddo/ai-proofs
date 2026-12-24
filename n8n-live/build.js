// Writes the demo workflows, copying the functions from src/demo-logic.js into the Code nodes.
//   node build.js   →  workflows/demo-1-bouni-ai-bot.json, demo-2-lead-pitch-generator.json, demo-3-invoice-parser.json
// Node types and versions match n8n 2.49 (stable). Import: n8n → Workflows → Import from file.
const fs = require('fs');
const path = require('path');
const L = require('./src/demo-logic');
const SHOP = require('./src/bouni-shop.json');
const CLINIC = require('./src/clinic.json');

// Sites allowed to call the public triggers from the browser.
const ORIGINS = 'https://abdur-rashid.com,https://www.abdur-rashid.com';

// The chat that gets hot-lead alerts. Not kept in this public repo: after import, open the
// "Telegram: hot lead" node and put your own chat id in place of this text.
const TELEGRAM_CHAT_PLACEHOLDER = 'YOUR_TELEGRAM_CHAT_ID';
// The mailbox the demo replies come from, for example "Abdur Rashid (demo) <demo@your-domain>". Set it after import.
const EMAIL_FROM_PLACEHOLDER = 'YOUR_FROM_ADDRESS';
// Where you get an email for every demo lead. Set it after import.
const OWNER_INBOX_PLACEHOLDER = 'YOUR_INBOX';

// Fixed IDs so the public URLs are known before import (see README).
const IDS = {
  chat: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1001',
  pitch: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1002',
  form: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1003',
  formEnd: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1004',
  receiptApi: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1005',
  chatHook: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1006',
  receiptMail: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1007',
  telegram: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1008',
  whatsapp: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1009',
};

const fn = (...names) => names.map((n) => L[n].toString()).join('\n\n');
const consts = (obj) => Object.entries(obj).map(([k, v]) => `const ${k} = ${JSON.stringify(v)};`).join('\n');

let n = 0;
const node = (name, type, typeVersion, position, parameters, extra = {}) =>
  ({ parameters, id: `9c2e4f10-0000-4000-8000-${String(++n).padStart(12, '0')}`, name, type, typeVersion, position, ...extra });
const code = (name, position, jsCode) => node(name, 'n8n-nodes-base.code', 2, position, { mode: 'runOnceForEachItem', jsCode });
const ifTrue = (name, position, field) => node(name, 'n8n-nodes-base.if', 2.2, position, {
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
    conditions: [{ id: 'ok', leftValue: `={{ $json.${field} }}`, rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }],
    combinator: 'and',
  },
  options: {},
});
const claude = (name, position, timeout) => node(name, 'n8n-nodes-base.httpRequest', 4.2, position, {
  method: 'POST',
  url: 'https://api.anthropic.com/v1/messages',
  authentication: 'genericCredentialType',
  genericAuthType: 'httpHeaderAuth',
  sendHeaders: true,
  headerParameters: { parameters: [
    { name: 'anthropic-version', value: '2023-06-01' },
  ] },
  sendBody: true,
  specifyBody: 'json',
  jsonBody: '={{ JSON.stringify($json.request) }}',
  options: { timeout },
}, {
  retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueErrorOutput',
  credentials: { httpHeaderAuth: { id: '', name: 'Claude API key (x-api-key)' } },
});
const link = (to, index = 0) => ({ node: to, type: 'main', index });
const flow = (name, nodes, connections, note) => ({
  name, nodes, connections, pinData: {},
  settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none', saveManualExecutions: true },
  meta: { templateCredsSetupCompleted: false, description: note },
});

// ---------- demo 1 ----------
const CODE1 = {
  limit: `${consts({ MODEL: L.MODEL, CONTACT: L.CONTACT, BOT_LIMITS: L.BOT_LIMITS, BOT_NET_LIMITS: L.BOT_NET_LIMITS, SHOP })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'quotaFree', 'hashKey', 'visitorKey', 'cleanChat', 'shopFacts', 'botSystem', 'buildChatRequest', 'limitReply')}\n\n` +
    `// Static data is kept between runs of the active workflow: today's counts and each visitor's last messages.\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\nsd.net = sd.net || {};\n` +
    `const { sessionId, text } = cleanChat($json.body);\n` +
    `if (!text) return { json: { allowed: false, output: 'প্রশ্নটা লিখুন। / Please type your question.' } };\n` +
    `// Two limits: per chat session and per network. The network is checked first, so a refused run uses neither.\n` +
    `const net = visitorKey($json.headers), now = Date.now();\n` +
    `const free = quotaFree(sd.net, net, BOT_NET_LIMITS, now);\n` +
    `if (!free.ok) return { json: { allowed: false, output: limitReply(free.reason) } };\n` +
    `const q = takeQuota(sd.quota, sessionId, BOT_LIMITS, now);\n` +
    `if (!q.ok) return { json: { allowed: false, output: limitReply(q.reason) } };\n` +
    `takeQuota(sd.net, net, BOT_NET_LIMITS, now);\n` +
    `const day = dhakaDay(Date.now());\nif (!sd.chats || sd.chats.day !== day) sd.chats = { day, s: {} };\n` +
    `const history = sd.chats.s[sessionId] || [];\n` +
    `return { json: { allowed: true, sessionId, text, request: buildChatRequest(history, text, SHOP) } };`,
  reply: `${consts({ BOT_HISTORY: L.BOT_HISTORY, BOT_SAFE_REPLY: L.BOT_SAFE_REPLY })}\n\n${fn('readClaude', 'rememberTurn')}\n\n` +
    `const asked = $('Limit + build request').item.json;\nconst r = readClaude($json);\n` +
    `if (!r.ok) return { json: { output: BOT_SAFE_REPLY } };\n` +
    `const sd = $getWorkflowStaticData('global');\n` +
    `if (sd.chats && sd.chats.s) sd.chats.s[asked.sessionId] = rememberTurn(sd.chats.s[asked.sessionId] || [], asked.text, r.text);\n` +
    `return { json: { output: r.text } };`,
  safe: `${consts({ BOT_SAFE_REPLY: L.BOT_SAFE_REPLY })}\n\n// Claude failed twice: the visitor still gets an answer.\nreturn { json: { output: BOT_SAFE_REPLY } };`,
  limited: `// Over the limit or empty: send the message prepared in "Limit + build request".\nreturn { json: { output: $json.output } };`,
};

const demo1 = flow('Demo 1 · Bouni AI shop bot (public chat)', [
  // A plain webhook at the address a Chat Trigger would have (/webhook/<id>/chat), so the website needs no
  // change, but unlike the Chat Trigger it passes the request headers on, which the per-network limit needs.
  node('Website chat', 'n8n-nodes-base.webhook', 2.1, [0, 0], {
    httpMethod: 'POST', path: `${IDS.chat}/chat`, responseMode: 'lastNode', responseData: 'firstEntryJson',
    options: { allowedOrigins: ORIGINS, ignoreBots: true },
  }, { webhookId: IDS.chatHook }),
  code('Limit + build request', [220, 0], CODE1.limit),
  ifTrue('Allowed?', [440, 0], 'allowed'),
  claude('Ask Claude', [660, -100], 60000),
  code('Reply + remember', [880, -180], CODE1.reply),
  code('Safe reply', [880, -20], CODE1.safe),
  code('Limit reply', [660, 140], CODE1.limited),
], {
  'Website chat': { main: [[link('Limit + build request')]] },
  'Limit + build request': { main: [[link('Allowed?')]] },
  'Allowed?': { main: [[link('Ask Claude')], [link('Limit reply')]] },
  'Ask Claude': { main: [[link('Reply + remember')], [link('Safe reply')]] },
}, 'Public chat for a website widget. 5 messages per visitor, 200 per day for everyone. Answers only from the GadgetBari demo catalog.');

// ---------- demo 2 ----------
const CODE2 = {
  check: `${consts({ MODEL: L.MODEL, PITCH_LIMITS: L.PITCH_LIMITS, PITCH_NET_LIMITS: L.PITCH_NET_LIMITS, PITCH_SCHEMA: L.PITCH_SCHEMA })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'quotaFree', 'hashKey', 'visitorKey', 'cleanLead', 'buildPitchRequest')}\n\n` +
    `const { lead, errors } = cleanLead($json.body);\n` +
    `if (errors.includes('bot')) return { json: { ok: false, code: 400, body: { status: 'error', message: 'Rejected.' } } };\n` +
    `if (errors.length) return { json: { ok: false, code: 400, body: { status: 'error', message: 'Please check: ' + errors.join(', ').replace('business_type', 'business type') + '.' } } };\n` +
    `// Counts per email without keeping the email: only a hash is stored, and it is cleared every day.\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\nsd.net = sd.net || {};\n` +
    `const net = visitorKey($json.headers), now = Date.now();\n` +
    `if (!quotaFree(sd.net, net, PITCH_NET_LIMITS, now).ok) return { json: { ok: false, code: 429, body: { status: 'error', message: 'Many pitches came from this network today. Please try again tomorrow.' } } };\n` +
    `const q = takeQuota(sd.quota, hashKey(lead.email), PITCH_LIMITS, now);\n` +
    `if (!q.ok) return { json: { ok: false, code: 429, body: { status: 'error', message: q.reason === 'daily' ? "Today's demo limit is used up. Please try again tomorrow." : 'This email has had its 3 demo pitches today.' } } };\n` +
    `takeQuota(sd.net, net, PITCH_NET_LIMITS, now);\n` +
    `// Claude gets only the first name and the business type. The full lead goes on to the owner's email (the site\n` +
    `// says so), and the visitor's email to the reply email only if they ticked the box. Never to Claude or Telegram.\n` +
    `return { json: { ok: true, request: buildPitchRequest(lead), lead: { first: lead.first, business_type: lead.business_type }, key: hashKey(lead.email), ` +
    `owner_lead: { name: lead.name, email: lead.email, business_type: lead.business_type, wants_email: lead.wants_email }, ...(lead.wants_email ? { send_to: lead.email } : {}) } };`,
  read: `${consts({ HOT_SCORE: L.HOT_SCORE, ALERT_LIMITS: L.ALERT_LIMITS })}\n\n` +
    `${consts({ CONTACT: L.CONTACT })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'readClaude', 'readJson', 'readIdea', 'readPitch', 'isHot', 'hotAlertText', 'escapeHtml', 'pitchEmail', 'ownerEmail')}\n\n` +
    `const asked = $('Check + limit').item.json;\nconst p = readPitch($json);\n` +
    `if (!p) return { json: { code: 503, alert: false, email: null, owner: ownerEmail(asked.owner_lead, null), body: { status: 'error', message: 'The AI could not write a pitch right now. Please try again.' } } };\n` +
    `// Hot leads ping the owner's Telegram, within their own daily limit.\n` +
    `let alert = false;\nlet alertText = '';\n` +
    `if (isHot(p.score)) {\n  const sd = $getWorkflowStaticData('global');\n  sd.alerts = sd.alerts || {};\n` +
    `  if (takeQuota(sd.alerts, asked.key, ALERT_LIMITS, Date.now()).ok) { alert = true; alertText = hotAlertText(asked.lead, p); }\n}\n` +
    `// The visitor sees the score and the exact message the owner got, so the demo can be checked from the page.\n` +
    `// The reply goes to the lead's inbox too, if they asked for it.\n` +
    `const email = asked.send_to ? { to: asked.send_to, ...pitchEmail(asked.lead, p) } : null;\n` +
    `return { json: { code: 200, alert, alertText, email, owner: ownerEmail(asked.owner_lead, p), body: { status: 'success', pitch: p.pitch, ideas: p.ideas, score: p.score, reason: p.reason, hot: isHot(p.score), alerted: alert, alert_text: alertText, emailing: Boolean(email) } } };`,
  failed: `${consts({ HOT_SCORE: L.HOT_SCORE })}\n\n${fn('isHot', 'escapeHtml', 'ownerEmail')}\n\n` +
    `// Claude failed twice. The visitor gets a polite error; the owner still hears about the lead.\n` +
    `const asked = $('Check + limit').item.json;\n` +
    `return { json: { code: 503, owner: ownerEmail(asked.owner_lead, null), body: { status: 'error', message: 'The AI is busy right now. Please try again in a minute.' } } };`,
};

const demo2 = flow('Demo 2 · Lead → AI pitch (webhook)', [
  node('Lead form (POST)', 'n8n-nodes-base.webhook', 2.1, [0, 0], {
    httpMethod: 'POST', path: 'lead-pitch', responseMode: 'responseNode',
    options: { allowedOrigins: ORIGINS, ignoreBots: true },
  }, { webhookId: IDS.pitch }),
  code('Check + limit', [220, 0], CODE2.check),
  ifTrue('Valid?', [440, 0], 'ok'),
  claude('Write pitch with Claude', [660, -100], 60000),
  code('Read pitch', [880, -180], CODE2.read),
  code('AI failed', [880, -20], CODE2.failed),
  node('Send JSON', 'n8n-nodes-base.respondToWebhook', 1.5, [1100, 0], {
    respondWith: 'json',
    responseBody: '={{ JSON.stringify($json.body) }}',
    options: { responseCode: '={{ $json.code }}' },
  }),
  // Below "Send JSON" on the canvas, so n8n answers the website first and sends the alert after.
  ifTrue('Hot?', [1100, 220], 'alert'),
  node('Email it?', 'n8n-nodes-base.if', 2.2, [1100, 440], {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
      conditions: [{ id: 'mail', leftValue: '={{ $json.email }}', rightValue: '', operator: { type: 'object', operation: 'exists', singleValue: true } }],
      combinator: 'and',
    },
    options: {},
  }),
  node('Email the owner', 'n8n-nodes-base.emailSend', 2.1, [1320, 660], {
    fromEmail: EMAIL_FROM_PLACEHOLDER,
    toEmail: OWNER_INBOX_PLACEHOLDER,
    subject: '={{ $json.owner.subject }}',
    emailFormat: 'both',
    text: '={{ $json.owner.text }}',
    html: '={{ $json.owner.html }}',
    options: { appendAttribution: false, replyTo: '={{ $json.owner.replyTo }}' },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput',
    credentials: { smtp: { id: '', name: 'Demo mailbox (SMTP)' } },
  }),
  node('Email the reply', 'n8n-nodes-base.emailSend', 2.1, [1320, 440], {
    fromEmail: EMAIL_FROM_PLACEHOLDER,
    toEmail: '={{ $json.email.to }}',
    subject: '={{ $json.email.subject }}',
    emailFormat: 'both',
    text: '={{ $json.email.text }}',
    html: '={{ $json.email.html }}',
    options: { appendAttribution: false },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput',
    credentials: { smtp: { id: '', name: 'Demo mailbox (SMTP)' } },
  }),
  node('Telegram: hot lead', 'n8n-nodes-base.telegram', 1.2, [1320, 220], {
    chatId: TELEGRAM_CHAT_PLACEHOLDER,
    text: '={{ $json.alertText }}',
    additionalFields: { appendAttribution: false },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput',
    credentials: { telegramApi: { id: '', name: 'Telegram bot (hot leads)' } },
  }),
], {
  'Lead form (POST)': { main: [[link('Check + limit')]] },
  'Check + limit': { main: [[link('Valid?')]] },
  'Valid?': { main: [[link('Write pitch with Claude')], [link('Send JSON')]] },
  'Write pitch with Claude': { main: [[link('Read pitch')], [link('AI failed')]] },
  'Read pitch': { main: [[link('Send JSON'), link('Hot?'), link('Email it?'), link('Email the owner')]] },
  'Email it?': { main: [[link('Email the reply')], []] },
  'AI failed': { main: [[link('Send JSON'), link('Email the owner')]] },
  'Hot?': { main: [[link('Telegram: hot lead')], []] },
}, 'POST {name, email, business_type} → {status, pitch, ideas, score, hot, alerted}. 3 per email and 100 per day. Leads scoring 8+ ping Telegram (1 per email, 20 a day). Every lead is emailed to the owner. The email is never sent to the AI or to Telegram, and not kept on the server.');

// ---------- demo 3 ----------
const CODE3 = {
  check: `${consts({ MODEL: L.MODEL, CONTACT: L.CONTACT, PARSE_LIMITS: L.PARSE_LIMITS, MAX_FILE_BYTES: L.MAX_FILE_BYTES, FILE_KINDS: L.FILE_KINDS, INVOICE_SCHEMA: L.INVOICE_SCHEMA })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'escapeHtml', 'pageHtml', 'messageHtml', 'checkUpload', 'buildInvoiceRequest')}\n\n` +
    `const meta = ($('Upload receipt').item.binary || {}).receipt;\nconst up = checkUpload(meta);\n` +
    `if (!up.ok) return { json: { ok: false, html: messageHtml('File not accepted', up.error) } };\n` +
    `const built = buildInvoiceRequest($json.file_b64, up);\n` +
    `if (built.error) return { json: { ok: false, html: messageHtml('File not accepted', built.error) } };\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\n` +
    `const q = takeQuota(sd.quota, 'everyone', PARSE_LIMITS, Date.now());\n` +
    `if (!q.ok) return { json: { ok: false, html: messageHtml('Demo limit reached', "Today's demo limit is used up. Please try again tomorrow.") } };\n` +
    `return { json: { ok: true, request: built.request } };`,
  page: `${consts({ CONTACT: L.CONTACT, INVOICE_SCHEMA: L.INVOICE_SCHEMA, SHEET_HEAD: L.SHEET_HEAD })}\n\n` +
    `${fn('readClaude', 'readJson', 'escapeHtml', 'money', 'pageHtml', 'sheetRows', 'sheetTsv', 'invoiceHtml', 'messageHtml')}\n\n` +
    `const d = readJson($json, INVOICE_SCHEMA.required);\n` +
    `if (!d) return { json: { html: messageHtml('Could not read this file', 'The AI could not read it. Try a sharper photo with the whole receipt in view.') } };\n` +
    `return { json: { html: invoiceHtml(d) } };`,
  failed: `${consts({ CONTACT: L.CONTACT })}\n\n${fn('escapeHtml', 'pageHtml', 'messageHtml')}\n\n` +
    `// Claude failed twice.\nreturn { json: { html: messageHtml('The AI is busy', 'Please try again in a minute.') } };`,
};

const demo3 = flow('Demo 3 · AI receipt & invoice parser (form)', [
  node('Upload receipt', 'n8n-nodes-base.formTrigger', 2.6, [0, 0], {
    formTitle: 'AI receipt & invoice reader (demo)',
    formDescription: 'Upload a photo or PDF of a receipt or invoice. AI reads the vendor, date, items and total. ' +
      'Please use a sample receipt, not one with private details. Files are not stored.',
    formFields: { values: [{
      fieldLabel: 'Receipt or invoice (JPG, PNG, WEBP or PDF, up to 5 MB)',
      fieldType: 'file', fieldName: 'receipt', multipleFiles: false,
      acceptFileTypes: '.jpg,.jpeg,.png,.webp,.gif,.pdf', requiredField: true,
    }] },
    options: { appendAttribution: false, buttonLabel: 'Read my receipt', path: 'invoice-parser', ignoreBots: true },
  }, { webhookId: IDS.form }),
  node('File to base64', 'n8n-nodes-base.extractFromFile', 1.1, [220, 0], {
    operation: 'binaryToPropery', binaryPropertyName: 'receipt', destinationKey: 'file_b64', options: { keepSource: 'json' },
  }),
  code('Check, limit, build request', [440, 0], CODE3.check),
  ifTrue('Accepted?', [660, 0], 'ok'),
  claude('Read with Claude', [880, -100], 120000),
  code('Make result page', [1100, -180], CODE3.page),
  code('AI failed page', [1100, -20], CODE3.failed),
  node('Show result', 'n8n-nodes-base.form', 2.5, [1320, 0], {
    operation: 'completion', respondWith: 'showText', responseText: '={{ $json.html }}',
  }, { webhookId: IDS.formEnd }),
], {
  'Upload receipt': { main: [[link('File to base64')]] },
  'File to base64': { main: [[link('Check, limit, build request')]] },
  'Check, limit, build request': { main: [[link('Accepted?')]] },
  'Accepted?': { main: [[link('Read with Claude')], [link('Show result')]] },
  'Read with Claude': { main: [[link('Make result page')], [link('AI failed page')]] },
  'Make result page': { main: [[link('Show result')]] },
  'AI failed page': { main: [[link('Show result')]] },
}, 'n8n form → Claude reads a receipt image or PDF → structured summary on the completion page. 60 files per day. Successful runs are not saved.');

// ---------- demo 3, site version ----------
const CODE3B = {
  check: `${consts({ MODEL: L.MODEL, RECEIPT_API_LIMITS: L.RECEIPT_API_LIMITS, MAX_FILE_BYTES: L.MAX_FILE_BYTES, FILE_KINDS: L.FILE_KINDS, INVOICE_SCHEMA: L.INVOICE_SCHEMA, RECEIPT_SCHEMA: L.RECEIPT_SCHEMA })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'hashKey', 'checkUpload', 'cleanReceiptPost', 'visitorKey', 'buildInvoiceRequest', 'buildReceiptRequest')}\n\n` +
    `const c = cleanReceiptPost($json.body);\n` +
    `if (!c.ok) return { json: { ok: false, code: 400, body: { status: 'error', name: c.name, message: c.error } } };\n` +
    `const built = buildReceiptRequest(c.b64, c.up);\n` +
    `if (built.error) return { json: { ok: false, code: 400, body: { status: 'error', name: c.name, message: built.error } } };\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\n` +
    `const q = takeQuota(sd.quota, visitorKey($json.headers), RECEIPT_API_LIMITS, Date.now());\n` +
    `if (!q.ok) return { json: { ok: false, code: 429, body: { status: 'error', name: c.name, message: q.reason === 'daily' ? "Today's demo limit is used up. Please try again tomorrow." : 'This demo reads 15 files per visitor a day.' } } };\n` +
    `return { json: { ok: true, name: c.name, request: built.request } };`,
  read: `${consts({ INVOICE_SCHEMA: L.INVOICE_SCHEMA, EXPENSE_KINDS: L.EXPENSE_KINDS, SEAL_MINUTES: L.SEAL_MINUTES })}\n\n` +
    `${fn('readClaude', 'readJson', 'receiptData', 'receiptCheck', 'receiptResult', 'sha256', 'hmacHex', 'sealSecret', 'sealReceipt')}\n\n` +
    `const name = $('Check, limit, build request').item.json.name;\nconst d = readJson($json, INVOICE_SCHEMA.required);\n` +
    `if (!d) return { json: { code: 200, body: { status: 'error', name, message: 'The AI could not read this file. Try a sharper photo.' } } };\n` +
    `// The seal lets the website ask for this exact data by email later; nothing is kept here.\n` +
    `const data = receiptResult(d);\nconst seal = sealReceipt(sealSecret($getWorkflowStaticData('global')), name, data, Date.now());\n` +
    `return { json: { code: 200, body: { status: 'success', name, data, seal } } };`,
  mail: `${consts({ CONTACT: L.CONTACT, SHEET_MAIL_LIMITS: L.SHEET_MAIL_LIMITS, SHEET_MAIL_NET_LIMITS: L.SHEET_MAIL_NET_LIMITS, ALERT_LIMITS: L.ALERT_LIMITS, CSV_HEAD: L.CSV_HEAD })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'quotaFree', 'hashKey', 'visitorKey', 'escapeHtml', 'money', 'sha256', 'hmacHex', 'sealSecret', 'sealOk', 'cleanSheetPost', 'receiptsCsv', 'sheetEmail', 'sheetAlertText')}\n\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.mail = sd.mail || {};\nsd.mailNet = sd.mailNet || {};\nconst now = Date.now();\n` +
    `const c = cleanSheetPost($json.body, sealSecret(sd), now);\n` +
    `if (!c.ok) return { json: { ok: false, alert: false, code: 400, body: { status: 'error', message: c.error } } };\n` +
    `// One Telegram alert per email a day, also when the sheet itself can no longer be emailed.\nsd.alerts = sd.alerts || {};\n` +
    `const alert = takeQuota(sd.alerts, hashKey(c.email), ALERT_LIMITS, now).ok;\nconst alertText = sheetAlertText(c.receipts);\n` +
    `const net = visitorKey($json.headers);\nconst full = { json: { ok: false, alert, alertText, code: 429, body: { status: 'error', message: 'The demo has sent enough emails for today. The download still works.' } } };\n` +
    `if (!quotaFree(sd.mailNet, net, SHEET_MAIL_NET_LIMITS, now).ok) return full;\n` +
    `if (!takeQuota(sd.mail, hashKey(c.email), SHEET_MAIL_LIMITS, now).ok) return full;\n` +
    `takeQuota(sd.mailNet, net, SHEET_MAIL_NET_LIMITS, now);\n` +
    `return { json: { ok: true, alert, alertText, to: c.email, ...sheetEmail(c.receipts, c.bn) },\n` +
    `  binary: { sheet: { data: Buffer.from(receiptsCsv(c.receipts), 'utf8').toString('base64'), mimeType: 'text/csv', fileName: 'receipts.csv', fileExtension: 'csv' } } };`,
  mailed: `return { json: { code: 200, body: { status: 'success' } } };`,
  notMailed: `// The mail server refused twice. The visitor still has the table and the download.\nreturn { json: { code: 502, body: { status: 'error', message: 'The email could not be sent. The download still works.' } } };`,
  failed: `const name = $('Check, limit, build request').item.json.name;\n// Claude failed twice.\n` +
    `return { json: { code: 503, body: { status: 'error', name, message: 'The AI is busy right now. Please try again in a minute.' } } };`,
};

const demo3b = flow('Demo 3b · AI receipt reader API (website, many files)', [
  node('Receipt from website (POST)', 'n8n-nodes-base.webhook', 2.1, [0, 0], {
    httpMethod: 'POST', path: 'receipt-read', responseMode: 'responseNode',
    options: { allowedOrigins: ORIGINS, ignoreBots: true },
  }, { webhookId: IDS.receiptApi }),
  code('Check, limit, build request', [220, 0], CODE3B.check),
  ifTrue('Accepted?', [440, 0], 'ok'),
  claude('Read with Claude', [660, -100], 120000),
  code('Read receipt', [880, -180], CODE3B.read),
  code('AI failed', [880, -20], CODE3B.failed),
  node('Send JSON', 'n8n-nodes-base.respondToWebhook', 1.5, [1100, 0], {
    respondWith: 'json',
    responseBody: '={{ JSON.stringify($json.body) }}',
    options: { responseCode: '={{ $json.code }}' },
  }),
  // Second address in the same workflow, because both share the signing secret in its static data.
  node('Sheet by email (POST)', 'n8n-nodes-base.webhook', 2.1, [0, 320], {
    httpMethod: 'POST', path: 'receipt-email', responseMode: 'responseNode',
    options: { allowedOrigins: ORIGINS, ignoreBots: true },
  }, { webhookId: IDS.receiptMail }),
  code('Check seal, make CSV', [220, 320], CODE3B.mail),
  ifTrue('May send?', [440, 320], 'ok'),
  node('Email the sheet', 'n8n-nodes-base.emailSend', 2.1, [660, 260], {
    fromEmail: EMAIL_FROM_PLACEHOLDER,
    toEmail: '={{ $json.to }}',
    subject: '={{ $json.subject }}',
    emailFormat: 'both',
    text: '={{ $json.text }}',
    html: '={{ $json.html }}',
    options: { appendAttribution: false, fileAttachments: 'sheet' },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueErrorOutput',
    credentials: { smtp: { id: '', name: 'Demo mailbox (SMTP)' } },
  }),
  code('Sent', [880, 220], CODE3B.mailed),
  code('Not sent', [880, 380], CODE3B.notMailed),
  // Lowest on the canvas, so the email and the answer to the website go first.
  ifTrue('Alert the owner?', [440, 600], 'alert'),
  node('Telegram: receipt lead', 'n8n-nodes-base.telegram', 1.2, [660, 600], {
    chatId: TELEGRAM_CHAT_PLACEHOLDER,
    text: '={{ $json.alertText }}',
    additionalFields: { appendAttribution: false, parse_mode: 'HTML' },
  }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput',
    credentials: { telegramApi: { id: '', name: 'Telegram bot (hot leads)' } },
  }),
], {
  'Sheet by email (POST)': { main: [[link('Check seal, make CSV')]] },
  'Check seal, make CSV': { main: [[link('May send?'), link('Alert the owner?')]] },
  'Alert the owner?': { main: [[link('Telegram: receipt lead')], []] },
  'May send?': { main: [[link('Email the sheet')], [link('Send JSON')]] },
  'Email the sheet': { main: [[link('Sent')], [link('Not sent')]] },
  Sent: { main: [[link('Send JSON')]] },
  'Not sent': { main: [[link('Send JSON')]] },
  'Receipt from website (POST)': { main: [[link('Check, limit, build request')]] },
  'Check, limit, build request': { main: [[link('Accepted?')]] },
  'Accepted?': { main: [[link('Read with Claude')], [link('Send JSON')]] },
  'Read with Claude': { main: [[link('Read receipt')], [link('AI failed')]] },
  'Read receipt': { main: [[link('Send JSON')]] },
  'AI failed': { main: [[link('Send JSON')]] },
}, 'POST {name, mime, file_b64} → {status, name, data}. The website sends up to 5 files one by one and builds one sheet from them. 15 files per visitor, 60 a day. Files are not stored. POST receipt-email sends the signed results back as a CSV by email, 3 per address and 50 a day.');

// ---------- demo 4: Telegram ----------
const CODE4 = {
  check: `${consts({ TG_LIMITS: L.TG_LIMITS, TG_HELLO: L.TG_HELLO, MAX_FILE_BYTES: L.MAX_FILE_BYTES, FILE_KINDS: L.FILE_KINDS })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'hashKey', 'checkUpload', 'cleanTelegram')}\n\n` +
    `const t = cleanTelegram($json);\nif (t.act === 'none') return { json: { read: false, say: false } };\n` +
    `if (t.act === 'say') return { json: { read: false, say: true, chat: t.who.chat, text: t.text } };\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\n` +
    `const q = takeQuota(sd.quota, hashKey(t.who.chat), TG_LIMITS, Date.now());\n` +
    `if (!q.ok) return { json: { read: false, say: true, chat: t.who.chat, text: q.reason === 'daily' ? "Today's demo limit is used up, please try tomorrow.\\nআজকের ডেমো লিমিট শেষ, কাল চেষ্টা করুন।" : 'This demo reads 5 receipts a day.\\nএই ডেমো দিনে ৫টা রিসিট পড়ে।' } };\n` +
    `return { json: { read: true, chat: t.who.chat, who: t.who, first: q.used === 1, file_id: t.file_id, up: t.up } };`,
  build: `${consts({ MODEL: L.MODEL, MAX_FILE_BYTES: L.MAX_FILE_BYTES, INVOICE_SCHEMA: L.INVOICE_SCHEMA, RECEIPT_SCHEMA: L.RECEIPT_SCHEMA })}\n\n${fn('buildInvoiceRequest', 'buildReceiptRequest')}\n\n` +
    `const asked = $('Check + limit').item.json;\nconst built = buildReceiptRequest($json.file_b64, asked.up);\n` +
    `if (built.error) return { json: { ok: false, say: true, chat: asked.chat, text: built.error } };\n` +
    `return { json: { ok: true, request: built.request } };`,
  read: `${consts({ CONTACT: L.CONTACT, INVOICE_SCHEMA: L.INVOICE_SCHEMA, EXPENSE_KINDS: L.EXPENSE_KINDS })}\n\n` +
    `${fn('hashKey', 'readClaude', 'readJson', 'escapeHtml', 'money', 'receiptData', 'receiptCheck', 'receiptResult', 'receiptKey', 'telegramReceipt', 'telegramOwnerNote', 'seenBefore')}\n\n` +
    `const asked = $('Check + limit').item.json;\nconst d = readJson($json, INVOICE_SCHEMA.required);\n` +
    `// The owner hears about a person once a day, on their first receipt.\nconst owner = asked.first ? telegramOwnerNote(asked.who) : '';\n` +
    `if (!d) return { json: { chat: asked.chat, owner, tell: Boolean(owner), text: 'I could not read this one. Try a sharper photo.\\nএটা পড়া যায়নি, আরও পরিষ্কার ছবি দিন।' } };\n` +
    `const data = receiptResult(d);\nconst again = data.is_receipt && seenBefore($getWorkflowStaticData('global'), asked.chat, receiptKey(data));\n` +
    `return { json: { chat: asked.chat, owner, tell: Boolean(owner), text: telegramReceipt(data, again) } };`,
  failed: `// Telegram did not give the file, or Claude failed twice.\nreturn { json: { chat: $('Check + limit').item.json.chat, text: 'I am busy right now, please try again in a minute.\\nএকটু পরে আবার চেষ্টা করুন।' } };`,
};
const telegram = (name, position, chatId, text, onError = 'continueRegularOutput') => node(name, 'n8n-nodes-base.telegram', 1.2, position, {
  chatId, text, additionalFields: { appendAttribution: false, parse_mode: 'HTML', disable_web_page_preview: true },
}, {
  retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError,
  credentials: { telegramApi: { id: '', name: 'Telegram bot (receipts)' } },
});

const demo4 = flow('Demo 4 · Receipt bot on Telegram', [
  node('Telegram message', 'n8n-nodes-base.telegramTrigger', 1.2, [0, 0], { updates: ['message'], additionalFields: { download: false } }, {
    webhookId: IDS.telegram, credentials: { telegramApi: { id: '', name: 'Telegram bot (receipts)' } },
  }),
  code('Check + limit', [220, 0], CODE4.check),
  ifTrue('Read a file?', [440, 0], 'read'),
  ifTrue('Say something?', [660, 200], 'say'),
  node('Get the file', 'n8n-nodes-base.telegram', 1.2, [660, -100], { resource: 'file', operation: 'get', fileId: '={{ $json.file_id }}', download: true }, {
    retryOnFail: true, maxTries: 2, waitBetweenTries: 2000, onError: 'continueErrorOutput',
    credentials: { telegramApi: { id: '', name: 'Telegram bot (receipts)' } },
  }),
  node('File to base64', 'n8n-nodes-base.extractFromFile', 1.1, [880, -160], {
    operation: 'binaryToPropery', binaryPropertyName: 'data', destinationKey: 'file_b64', options: {},
  }),
  code('Build request', [1100, -160], CODE4.build),
  ifTrue('Size fine?', [1320, -160], 'ok'),
  claude('Read with Claude', [1540, -220], 120000),
  code('Write the answer', [1760, -300], CODE4.read),
  code('Failed', [1760, -60], CODE4.failed),
  telegram('Answer', [1980, 0], '={{ $json.chat }}', '={{ $json.text }}'),
  ifTrue('First today?', [1980, -300], 'tell'),
  telegram('Tell the owner', [2200, -300], TELEGRAM_CHAT_PLACEHOLDER, '={{ $json.owner }}'),
], {
  'Telegram message': { main: [[link('Check + limit')]] },
  'Check + limit': { main: [[link('Read a file?')]] },
  'Read a file?': { main: [[link('Get the file')], [link('Say something?')]] },
  'Say something?': { main: [[link('Answer')], []] },
  'Get the file': { main: [[link('File to base64')], [link('Failed')]] },
  'File to base64': { main: [[link('Build request')]] },
  'Build request': { main: [[link('Size fine?')]] },
  'Size fine?': { main: [[link('Read with Claude')], [link('Answer')]] },
  'Read with Claude': { main: [[link('Write the answer')], [link('Failed')]] },
  'Write the answer': { main: [[link('Answer'), link('First today?')]] },
  'First today?': { main: [[link('Tell the owner')], []] },
  Failed: { main: [[link('Answer')]] },
}, 'Send a receipt photo or PDF to a Telegram bot, get the items, total, kind of expense and an arithmetic check back. 5 per person and 40 a day. Files are not stored; needs a bot of its own.');

// ---------- demo 5: WhatsApp ----------
const CLINIC_FNS = ['hashKey', 'freeSlots', 'clinicStore'];
const CODE5 = {
  split: `${fn('hashKey', 'splitWhatsApp')}\n\n` +
    `// One webhook call can carry several messages; status updates carry none and stop here.\n` +
    `return $input.all().flatMap((it, i) => splitWhatsApp(it.json, Date.now()).map((m) => ({ json: m, pairedItem: i })));`,
  check: `${consts({ MODEL: L.MODEL, WA_LIMITS: L.WA_LIMITS, WA_MONTH: L.WA_MONTH, CLINIC_SCHEMA: L.CLINIC_SCHEMA, CLINIC })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'whatsAppBody', 'clinicSystem', 'buildClinicRequest', ...CLINIC_FNS)}\n\n` +
    `const who = $json, now = Date.now();\nconst sd = clinicStore($getWorkflowStaticData('global'), CLINIC, now);\n` +
    `const none = { ask: false, say: false };\nconst say = (text) => { sd.month.sent += 1; return { json: { ask: false, say: true, phoneId: who.phoneId, body: whatsAppBody(who, text) } }; };\n` +
    `// Meta can send the same message twice.\nconst seen = hashKey(who.id);\nif (sd.seen.includes(seen)) return { json: none };\nsd.seen.push(seen);\n` +
    `if (sd.month.sent >= WA_MONTH) return { json: none };\n` +
    `const q = takeQuota(sd.quota, who.key, WA_LIMITS, now);\n` +
    `if (!q.ok) {\n  // Said once a day per person, then quiet.\n  const day = dhakaDay(now);\n  if (!sd.told || sd.told.day !== day) sd.told = { day, keys: {} };\n` +
    `  if (sd.told.keys[who.key]) return { json: none };\n  sd.told.keys[who.key] = 1;\n` +
    `  return say("Today's demo limit is used up, please try again tomorrow. Want this bot for your business? ${L.CONTACT}\\nانتهى حد العرض التجريبي لهذا اليوم، حاول غدا.");\n}\n` +
    `if (!who.text) return say('Please write your question as text. I cannot read photos or voice messages yet.\\nالرجاء كتابة سؤالك كنص، لا يمكنني قراءة الصور أو الرسائل الصوتية.');\n` +
    `const chat = sd.chats[who.key];\nconst mine = sd.bookings.find((b) => b.key === who.key);\n` +
    `const days = freeSlots(CLINIC, sd.bookings, now);\n` +
    `return { json: { ask: true, say: false, who, first: q.used === 1, phoneId: who.phoneId,\n` +
    `  typing: { messaging_product: 'whatsapp', status: 'read', message_id: who.id, typing_indicator: { type: 'text' } },\n` +
    `  request: buildClinicRequest(CLINIC, chat ? chat.h : [], who.text, days, mine, now) } };`,
  book: `${consts({ WA_HISTORY: L.WA_HISTORY, WA_HELLO: L.WA_HELLO, WA_BUSY: L.WA_BUSY, CLINIC_SCHEMA: L.CLINIC_SCHEMA, CLINIC })}\n\n` +
    `${fn('readClaude', 'readJson', 'escapeHtml', 'whatsAppBody', 'slotText', 'bookingRow', 'applyClinic', 'clinicOwnerNote', ...CLINIC_FNS)}\n\n` +
    `const asked = $('Check + limit').item.json, who = asked.who, now = Date.now();\n` +
    `const sd = clinicStore($getWorkflowStaticData('global'), CLINIC, now);\nsd.month.sent += 1;\n` +
    `// Also runs when Claude failed twice: then there is no answer to read.\nconst d = readJson($json, CLINIC_SCHEMA.required);\n` +
    `const r = d ? applyClinic(sd, CLINIC, who, d, now) : { text: WA_BUSY, add: false, remove: false, remove_id: '', event: null, note: '', rows: [] };\nif (!r.text) r.text = WA_BUSY;\n` +
    `if (d) {\n  const h = [...((sd.chats[who.key] || {}).h || []), { role: 'user', content: who.text }, { role: 'assistant', content: r.text }];\n` +
    `  sd.chats[who.key] = { at: now, h: h.slice(-WA_HISTORY) };\n}\n` +
    `const owner = clinicOwnerNote(who, asked.first, r.note);\n` +
    `return { json: { phoneId: who.phoneId, body: whatsAppBody(who, asked.first ? r.text + '\\n\\n' + WA_HELLO : r.text), add: r.add, remove: r.remove, remove_id: r.remove_id, event: r.event, rows: r.rows, owner, tell: Boolean(owner) } };`,
  rows: `// One item per line for the sheet: moving an appointment changes the old line and adds a new one. No booking, no lines.\nreturn $input.all().flatMap((it, i) => (it.json.rows || []).map((json) => ({ json, pairedItem: i })));`,
};
// Meta's Cloud API through n8n's own WhatsApp credential, so the token never appears in the workflow.
const whatsapp = (name, position, field) => node(name, 'n8n-nodes-base.httpRequest', 4.2, position, {
  method: 'POST',
  url: '=https://graph.facebook.com/v27.0/{{ $json.phoneId }}/messages',
  authentication: 'predefinedCredentialType',
  nodeCredentialType: 'whatsAppApi',
  sendBody: true,
  specifyBody: 'json',
  jsonBody: `={{ JSON.stringify($json.${field}) }}`,
  options: { timeout: 15000 },
}, { credentials: { whatsAppApi: { id: '', name: 'WhatsApp (send)' } } });
const SHEET_URL_PLACEHOLDER = 'PASTE_YOUR_GOOGLE_SHEET_URL';
const calendar = (name, position, parameters) => node(name, 'n8n-nodes-base.googleCalendar', 1.3, position, {
  resource: 'event', calendar: { __rl: true, mode: 'list', value: 'primary' }, ...parameters,
}, { onError: 'continueRegularOutput', credentials: { googleCalendarOAuth2Api: { id: '', name: 'Google Calendar (clinic)' } } });

const demo5 = flow('Demo 5 · Clinic booking bot on WhatsApp', [
  node('WhatsApp message', 'n8n-nodes-base.whatsAppTrigger', 1, [0, 0], { updates: ['messages'], options: {} }, {
    webhookId: IDS.whatsapp, credentials: { whatsAppTriggerApi: { id: '', name: 'WhatsApp app (receive)' } },
  }),
  node('One item per message', 'n8n-nodes-base.code', 2, [220, 0], { mode: 'runOnceForAllItems', jsCode: CODE5.split }),
  code('Check + limit', [440, 0], CODE5.check),
  ifTrue('Ask the AI?', [660, 0], 'ask'),
  { ...whatsapp('Show typing', [880, -260], 'typing'), onError: 'continueRegularOutput' },
  claude('Ask Claude', [880, -80], 25000),
  code('Check + book', [1100, -80], CODE5.book),
  ifTrue('Say something?', [880, 160], 'say'),
  { ...whatsapp('Send reply', [1320, 0], 'body'), retryOnFail: true, maxTries: 2, waitBetweenTries: 2000 },
  ifTrue('Old time to remove?', [1320, 200], 'remove'),
  calendar('Remove from calendar', [1540, 180], { operation: 'delete', eventId: '={{ $json.remove_id }}', options: {} }),
  ifTrue('New time to add?', [1320, 380], 'add'),
  calendar('Add to calendar', [1540, 360], {
    operation: 'create', start: '={{ $json.event.start }}', end: '={{ $json.event.end }}', useDefaultReminders: true,
    additionalFields: { id: '={{ $json.event.id }}', summary: '={{ $json.event.summary }}', description: '={{ $json.event.description }}' },
  }),
  ifTrue('Tell the owner?', [1320, 560], 'tell'),
  node('Tell the owner', 'n8n-nodes-base.telegram', 1.2, [1540, 540], {
    chatId: TELEGRAM_CHAT_PLACEHOLDER, text: '={{ $json.owner }}', additionalFields: { appendAttribution: false, parse_mode: 'HTML' },
  }, { onError: 'continueRegularOutput', credentials: { telegramApi: { id: '', name: 'Telegram bot (hot leads)' } } }),
  node('Lines for the sheet', 'n8n-nodes-base.code', 2, [1320, 740], { mode: 'runOnceForAllItems', jsCode: CODE5.rows }),
  // RAW: what a patient types is stored as text and never runs as a formula.
  node('Write to sheet', 'n8n-nodes-base.googleSheets', 4.5, [1540, 740], {
    operation: 'appendOrUpdate',
    documentId: { __rl: true, mode: 'url', value: SHEET_URL_PLACEHOLDER },
    sheetName: { __rl: true, mode: 'name', value: 'Bookings' },
    columns: { mappingMode: 'autoMapInputData', matchingColumns: ['Booking ID'], value: {}, schema: [] },
    options: { cellFormat: 'RAW' },
  }, { onError: 'continueRegularOutput', retryOnFail: true, maxTries: 3, waitBetweenTries: 3000, credentials: { googleSheetsOAuth2Api: { id: '', name: 'Google Sheets (clinic)' } } }),
], {
  'WhatsApp message': { main: [[link('One item per message')]] },
  'One item per message': { main: [[link('Check + limit')]] },
  'Check + limit': { main: [[link('Ask the AI?')]] },
  'Ask the AI?': { main: [[link('Show typing'), link('Ask Claude')], [link('Say something?')]] },
  'Ask Claude': { main: [[link('Check + book')], [link('Check + book')]] },
  'Check + book': { main: [[link('Send reply'), link('Old time to remove?'), link('New time to add?'), link('Tell the owner?'), link('Lines for the sheet')]] },
  'Lines for the sheet': { main: [[link('Write to sheet')]] },
  'Say something?': { main: [[link('Send reply')], []] },
  'Old time to remove?': { main: [[link('Remove from calendar')], []] },
  'New time to add?': { main: [[link('Add to calendar')], []] },
  'Tell the owner?': { main: [[link('Tell the owner')], []] },
}, 'A made-up clinic on WhatsApp: answers questions in English and Arabic, offers free times, books, moves and cancels, writes to Google Calendar and a Google Sheet, and hands over to a person. 15 messages per person and 60 a day.');

const out = path.join(__dirname, 'workflows');
fs.mkdirSync(out, { recursive: true });
const files = {
  'demo-1-bouni-ai-bot.json': demo1,
  'demo-2-lead-pitch-generator.json': demo2,
  'demo-3-invoice-parser.json': demo3,
  'demo-3b-receipt-api.json': demo3b,
  'demo-4-telegram-receipt-bot.json': demo4,
  'demo-5-whatsapp-booking-bot.json': demo5,
};
for (const [f, wf] of Object.entries(files)) fs.writeFileSync(path.join(out, f), JSON.stringify(wf, null, 2) + '\n');
if (require.main === module) console.log('Wrote', Object.keys(files).join(', '));
module.exports = { files, CODE1, CODE2, CODE3, CODE3B, CODE4, CODE5, IDS, ORIGINS, TELEGRAM_CHAT_PLACEHOLDER, EMAIL_FROM_PLACEHOLDER, OWNER_INBOX_PLACEHOLDER };
