// Writes the two n8n workflows, copying the functions from src/lead-logic.js into the Code nodes.
//   node build.js   →  n8n/lead-scoring.json, n8n/error-alert.json
const fs = require('fs');
const path = require('path');
const logic = require('./src/lead-logic');

const fn = (...names) => names.map((n) => logic[n].toString()).join('\n\n');
const constFreeMail = 'const FREE_MAIL = ' + JSON.stringify(logic.FREE_MAIL) + ';';
let n = 0;
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({ parameters, id: `7b1d2c3e-0000-4000-8000-${String(++n).padStart(12, '0')}`, name, type, typeVersion, position, ...extra });
const code = (name, position, jsCode) => node(name, 'n8n-nodes-base.code', 2, position, { mode: 'runOnceForEachItem', jsCode });
const retry = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000 };

const CODE = {
  clean: `${constFreeMail}\n\n${fn('normalizeLead', 'dedupeKey', 'isDuplicate')}\n\n` +
    `// Saved between runs of the active workflow: who sent the form in the last 30 days.\n` +
    `const seen = $getWorkflowStaticData('global');\nseen.leads = seen.leads || {};\n` +
    `const { lead, errors } = normalizeLead($json.body || $json);\nconst key = dedupeKey(lead);\n` +
    `const duplicate = errors.length ? false : isDuplicate(key, seen.leads);\nreturn { json: { lead, errors, key, duplicate } };`,
  request: `${fn('buildScoreRequest')}\n\nreturn { json: { lead: $json.lead, request: buildScoreRequest($json.lead) } };`,
  read: `${fn('parseScore', 'ruleScore', 'tierFor')}\n\n` +
    `const lead = $('Build Claude request').item.json.lead;\nconst ai = parseScore($json);\nconst s = ai || ruleScore(lead);\n` +
    `const lead_key = $('Clean + dedupe').item.json.key;
return { json: { lead_key, ...lead, ...s, reasons: s.reasons.join('; '), tier: tierFor(s.score), ai_failed: !ai } };`,
  fallback: `${fn('ruleScore', 'tierFor')}\n\n` +
    `// The Claude call failed 3 times: score by rules so the lead still reaches the CRM.\n` +
    `const lead = $('Build Claude request').item.json.lead;\nconst s = ruleScore(lead);\n` +
    `const lead_key = $('Clean + dedupe').item.json.key;
return { json: { lead_key, ...lead, ...s, reasons: s.reasons.join('; '), tier: tierFor(s.score), ai_failed: true } };`,
};

const crmColumns = ['lead_key', 'received_at', 'name', 'email', 'phone', 'company', 'website', 'budget_usd', 'source', 'message', 'score', 'tier', 'reasons', 'next_step', 'scored_by', 'ai_failed'];

const leadFlow = {
  name: 'Lead → AI score → CRM',
  nodes: [
    node('Lead in', 'n8n-nodes-base.webhook', 2, [0, 0], { httpMethod: 'POST', path: 'lead', authentication: 'headerAuth', responseMode: 'onReceived', options: {} },
      { credentials: { httpHeaderAuth: { id: '', name: 'Lead form secret' } } }),
    code('Clean + dedupe', [220, 0], CODE.clean),
    node('New and usable?', 'n8n-nodes-base.if', 2, [440, 0], {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [
          { id: 'c1', leftValue: '={{ $json.duplicate }}', rightValue: false, operator: { type: 'boolean', operation: 'false', singleValue: true } },
          { id: 'c2', leftValue: '={{ $json.errors.length }}', rightValue: 0, operator: { type: 'number', operation: 'equals' } },
        ],
        combinator: 'and',
      },
      options: {},
    }),
    node('Skip (duplicate or junk)', 'n8n-nodes-base.noOp', 1, [660, 160], {}),
    code('Build Claude request', [660, -80], CODE.request),
    node('Score with Claude', 'n8n-nodes-base.httpRequest', 4.2, [880, -80], {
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
      options: { timeout: 60000 },
    }, { ...retry, onError: 'continueErrorOutput', credentials: { httpHeaderAuth: { id: '', name: 'Claude API key (x-api-key)' } } }),
    code('Read score', [1100, -160], CODE.read),
    code('Score by rules', [1100, 0], CODE.fallback),
    node('Add to CRM sheet', 'n8n-nodes-base.googleSheets', 4.5, [1320, -80], {
      operation: 'appendOrUpdate',
      documentId: { __rl: true, mode: 'url', value: 'PASTE_YOUR_GOOGLE_SHEET_URL' },
      sheetName: { __rl: true, mode: 'name', value: 'Leads' },
      columns: { mappingMode: 'defineBelow', matchingColumns: ['lead_key'], value: Object.fromEntries(crmColumns.map((c) => [c, `={{ $json.${c} }}`])) },
      options: {},
    }, { ...retry, credentials: { googleSheetsOAuth2Api: { id: '', name: 'Google Sheets' } } }),
    node('Hot lead?', 'n8n-nodes-base.if', 2, [1540, -80], {
      conditions: {
        options: { caseSensitive: true, typeValidation: 'loose' },
        conditions: [{ id: 'c3', leftValue: "={{ $('Add to CRM sheet').item.json.tier || $json.tier }}", rightValue: 'hot', operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      options: {},
    }),
    node('Telegram: hot lead', 'n8n-nodes-base.telegram', 1.2, [1760, -160], {
      chatId: 'PASTE_YOUR_TELEGRAM_CHAT_ID',
      text: "=🔥 Hot lead ({{ $json.score }}/100): {{ $json.name }}{{ $json.company ? ' · ' + $json.company : '' }}\n{{ $json.email }} {{ $json.phone }}\nBudget: ${{ $json.budget_usd }}\n\n{{ $json.reasons }}\nNext: {{ $json.next_step }}",
      additionalFields: { appendAttribution: false },
    }, { ...retry, credentials: { telegramApi: { id: '', name: 'Telegram bot' } } }),
  ],
  connections: {
    'Lead in': { main: [[{ node: 'Clean + dedupe', type: 'main', index: 0 }]] },
    'Clean + dedupe': { main: [[{ node: 'New and usable?', type: 'main', index: 0 }]] },
    'New and usable?': { main: [[{ node: 'Build Claude request', type: 'main', index: 0 }], [{ node: 'Skip (duplicate or junk)', type: 'main', index: 0 }]] },
    'Build Claude request': { main: [[{ node: 'Score with Claude', type: 'main', index: 0 }]] },
    'Score with Claude': { main: [[{ node: 'Read score', type: 'main', index: 0 }], [{ node: 'Score by rules', type: 'main', index: 0 }]] },
    'Read score': { main: [[{ node: 'Add to CRM sheet', type: 'main', index: 0 }]] },
    'Score by rules': { main: [[{ node: 'Add to CRM sheet', type: 'main', index: 0 }]] },
    'Add to CRM sheet': { main: [[{ node: 'Hot lead?', type: 'main', index: 0 }]] },
    'Hot lead?': { main: [[{ node: 'Telegram: hot lead', type: 'main', index: 0 }], []] },
  },
  settings: { executionOrder: 'v1', errorWorkflow: 'SET_TO_THE_ID_OF_ERROR_ALERT_WORKFLOW' },
  pinData: {},
};

n = 100;
const errorFlow = {
  name: 'Error alert (Telegram)',
  nodes: [
    node('Workflow failed', 'n8n-nodes-base.errorTrigger', 1, [0, 0], {}),
    node('Telegram: error', 'n8n-nodes-base.telegram', 1.2, [240, 0], {
      chatId: 'PASTE_YOUR_TELEGRAM_CHAT_ID',
      text: '=⚠️ n8n workflow failed: {{ $json.workflow.name }}\nStep: {{ $json.execution.lastNodeExecuted }}\nError: {{ $json.execution.error.message }}\n{{ $json.execution.url }}',
      additionalFields: { appendAttribution: false },
    }, { ...retry, credentials: { telegramApi: { id: '', name: 'Telegram bot' } } }),
  ],
  connections: { 'Workflow failed': { main: [[{ node: 'Telegram: error', type: 'main', index: 0 }]] } },
  settings: { executionOrder: 'v1' },
  pinData: {},
};

const out = path.join(__dirname, 'n8n');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'lead-scoring.json'), JSON.stringify(leadFlow, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'error-alert.json'), JSON.stringify(errorFlow, null, 2) + '\n');
if (require.main === module) console.log('Wrote n8n/lead-scoring.json and n8n/error-alert.json');
module.exports = { CODE };
