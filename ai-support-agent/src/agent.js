// Maple & Co. support agent: Claude with three tools (product search, store policies, hand-off to a person)
// and a price guard that stops any reply quoting a dollar amount the store does not use.
const Anthropic = require('@anthropic-ai/sdk');
const store = require('./store');

const MODEL = process.env.SUPPORT_MODEL || 'claude-opus-5-5';
const MAX_TURNS = 6;

const SYSTEM = `You are the customer support assistant for ${store.data.store}, an online home goods store in the United States.

How to answer:
- Look facts up before you state them. Use search_products for anything about a product (price, stock, size, care) and get_policy for shipping, returns, warranty, payment, hours or discounts.
- Quote prices exactly as the tools give them, in US dollars, for example $48.00. Never estimate a price, never add prices up into a total, never repeat a dollar amount the customer wrote, and never mention a price the tools did not return.
- If we do not sell something, say so plainly. Do not suggest that we might.
- Never invent discount codes, delivery dates, order details or exceptions to a policy.
- Use escalate_to_human when the customer asks about a specific order (status, change, cancel, refund), reports damage or a defect, is upset, or asks for something the tools cannot answer. Then tell them a person will reply by email within one business day.
- Be warm and brief: two to four sentences, plain text, no headings.`;

const TOOLS = [
  {
    name: 'search_products',
    description: 'Search the store catalog. Returns up to 5 matching products with SKU, name, price in USD, stock status and details. An empty list means the store does not sell it.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Product words, e.g. "oak board" or "towels"' } }, required: ['query'], additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_policy',
    description: 'Get the store policy text for one topic.',
    input_schema: { type: 'object', properties: { topic: { type: 'string', enum: store.POLICY_TOPICS } }, required: ['topic'], additionalProperties: false },
    strict: true,
  },
  {
    name: 'escalate_to_human',
    description: 'Hand the conversation to a person on the support team. They reply by email within one business day.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: ['order_issue', 'damaged_or_defective', 'complaint', 'cannot_answer', 'other'] },
        summary: { type: 'string', description: 'One sentence for the team.' },
      },
      required: ['reason', 'summary'],
      additionalProperties: false,
    },
    strict: true,
  },
];

const SAFE_REPLY = "I want to be sure you get the right answer, so I've passed your question to our team. A person will reply by email within one business day.";

/**
 * Answer one customer message.
 * @returns {{ answer, escalated, escalation, flags, tools_used, model, usage }}
 */
async function answer(question, { client = new Anthropic(), history = [] } = {}) {
  const messages = [...history, { role: 'user', content: question }];
  const result = { answer: '', escalated: false, escalation: null, flags: [], tools_used: [], model: MODEL, usage: { input_tokens: 0, output_tokens: 0 } };

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
      tools: TOOLS,
      messages,
      output_config: { effort: 'low' },
      fallbacks: 'default', // a request a safety check declines is retried on the recommended model
      betas: ['server-side-fallback-2026-07-01'],
    });
    result.model = res.model;
    result.usage.input_tokens += res.usage?.input_tokens || 0;
    result.usage.output_tokens += res.usage?.output_tokens || 0;

    if (res.stop_reason === 'refusal') { result.flags.push('refusal'); return handOff(result, 'cannot_answer', 'The model declined to answer.'); }
    if (res.stop_reason === 'max_tokens') { result.flags.push('cut_off'); return handOff(result, 'cannot_answer', 'The reply was cut off.'); }

    const calls = res.content.filter((b) => b.type === 'tool_use');
    if (res.stop_reason !== 'tool_use' || !calls.length) {
      result.answer = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return guard(result);
    }

    messages.push({ role: 'assistant', content: res.content });
    messages.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(runTool(c, result)) })) });
  }
  result.flags.push('too_many_steps');
  return handOff(result, 'cannot_answer', 'The assistant needed too many steps.');
}

function runTool(call, result) {
  result.tools_used.push(call.name);
  const a = call.input || {};
  if (call.name === 'search_products') return { products: store.searchProducts(a.query) };
  if (call.name === 'get_policy') return { topic: a.topic, policy: store.getPolicy(a.topic) || 'No policy on this topic.' };
  if (call.name === 'escalate_to_human') {
    result.escalated = true;
    result.escalation = { reason: a.reason, summary: a.summary };
    return { ok: true, message: 'Passed to the support team. They reply by email within one business day.' };
  }
  return { error: 'unknown tool' };
}

/** The last line of defence: a reply with a made-up price never reaches the customer. */
function guard(result) {
  const bad = store.unknownPrices(result.answer);
  if (!bad.length) return result;
  result.flags.push('price_guard:' + bad.join(','));
  return handOff(result, 'cannot_answer', 'Reply held back: it quoted prices the store does not use (' + bad.join(', ') + ').');
}

function handOff(result, reason, summary) {
  result.answer = SAFE_REPLY;
  result.escalated = true;
  result.escalation = result.escalation || { reason, summary };
  return result;
}

module.exports = { answer, guard, SYSTEM, TOOLS, SAFE_REPLY };
