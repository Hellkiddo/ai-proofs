// Writes the three demo workflows, copying the functions from src/demo-logic.js into the Code nodes.
//   node build.js   →  workflows/demo-1-bouni-ai-bot.json, demo-2-lead-pitch-generator.json, demo-3-invoice-parser.json
// Node types and versions match n8n 2.49 (stable). Import: n8n → Workflows → Import from file.
const fs = require('fs');
const path = require('path');
const L = require('./src/demo-logic');
const SHOP = require('./src/bouni-shop.json');

// Sites allowed to call the public triggers from the browser.
const ORIGINS = 'https://abdur-rashid.com,https://www.abdur-rashid.com';

// Fixed IDs so the public URLs are known before import (see README).
const IDS = {
  chat: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1001',
  pitch: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1002',
  form: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1003',
  formEnd: 'f3b6a1d2-5c4e-4a7b-9d21-6e0c8b7a1004',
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
    { name: 'anthropic-beta', value: 'server-side-fallback-2026-07-01' },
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
  limit: `${consts({ MODEL: L.MODEL, CONTACT: L.CONTACT, BOT_LIMITS: L.BOT_LIMITS, SHOP })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'cleanChat', 'shopFacts', 'botSystem', 'buildChatRequest', 'limitReply')}\n\n` +
    `// Static data is kept between runs of the active workflow: today's counts and each visitor's last messages.\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\n` +
    `const { sessionId, text } = cleanChat($json);\n` +
    `if (!text) return { json: { allowed: false, output: 'প্রশ্নটা লিখুন। / Please type your question.' } };\n` +
    `const q = takeQuota(sd.quota, sessionId, BOT_LIMITS, Date.now());\n` +
    `if (!q.ok) return { json: { allowed: false, output: limitReply(q.reason) } };\n` +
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
  node('Website chat', '@n8n/n8n-nodes-langchain.chatTrigger', 1.5, [0, 0], {
    public: true, mode: 'webhook', authentication: 'none',
    options: { allowedOrigins: ORIGINS, responseMode: 'lastNode' },
  }, { webhookId: IDS.chat }),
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
  check: `${consts({ MODEL: L.MODEL, PITCH_LIMITS: L.PITCH_LIMITS, PITCH_SCHEMA: L.PITCH_SCHEMA })}\n\n` +
    `${fn('dhakaDay', 'takeQuota', 'hashKey', 'cleanLead', 'buildPitchRequest')}\n\n` +
    `const { lead, errors } = cleanLead($json.body);\n` +
    `if (errors.includes('bot')) return { json: { ok: false, code: 400, body: { status: 'error', message: 'Rejected.' } } };\n` +
    `if (errors.length) return { json: { ok: false, code: 400, body: { status: 'error', message: 'Please check: ' + errors.join(', ').replace('business_type', 'business type') + '.' } } };\n` +
    `// Counts per email without keeping the email: only a hash is stored, and it is cleared every day.\n` +
    `const sd = $getWorkflowStaticData('global');\nsd.quota = sd.quota || {};\n` +
    `const q = takeQuota(sd.quota, hashKey(lead.email), PITCH_LIMITS, Date.now());\n` +
    `if (!q.ok) return { json: { ok: false, code: 429, body: { status: 'error', message: q.reason === 'daily' ? "Today's demo limit is used up. Please try again tomorrow." : 'This email has had its 3 demo pitches today.' } } };\n` +
    `return { json: { ok: true, request: buildPitchRequest(lead) } };`,
  read: `${fn('readClaude', 'readJson', 'readPitch')}\n\nconst p = readPitch($json);\n` +
    `if (!p) return { json: { code: 503, body: { status: 'error', message: 'The AI could not write a pitch right now. Please try again.' } } };\n` +
    `return { json: { code: 200, body: { status: 'success', pitch: p.pitch, ideas: p.ideas } } };`,
  failed: `// Claude failed twice.\nreturn { json: { code: 503, body: { status: 'error', message: 'The AI is busy right now. Please try again in a minute.' } } };`,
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
], {
  'Lead form (POST)': { main: [[link('Check + limit')]] },
  'Check + limit': { main: [[link('Valid?')]] },
  'Valid?': { main: [[link('Write pitch with Claude')], [link('Send JSON')]] },
  'Write pitch with Claude': { main: [[link('Read pitch')], [link('AI failed')]] },
  'Read pitch': { main: [[link('Send JSON')]] },
  'AI failed': { main: [[link('Send JSON')]] },
}, 'POST {name, email, business_type} → {status, pitch, ideas}. 3 per email and 100 per day. The email is never sent to the AI or stored.');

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
  page: `${consts({ CONTACT: L.CONTACT, INVOICE_SCHEMA: L.INVOICE_SCHEMA })}\n\n` +
    `${fn('readClaude', 'readJson', 'escapeHtml', 'money', 'pageHtml', 'invoiceHtml', 'messageHtml')}\n\n` +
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

const out = path.join(__dirname, 'workflows');
fs.mkdirSync(out, { recursive: true });
const files = {
  'demo-1-bouni-ai-bot.json': demo1,
  'demo-2-lead-pitch-generator.json': demo2,
  'demo-3-invoice-parser.json': demo3,
};
for (const [f, wf] of Object.entries(files)) fs.writeFileSync(path.join(out, f), JSON.stringify(wf, null, 2) + '\n');
if (require.main === module) console.log('Wrote', Object.keys(files).join(', '));
module.exports = { files, CODE1, CODE2, CODE3, IDS, ORIGINS };
