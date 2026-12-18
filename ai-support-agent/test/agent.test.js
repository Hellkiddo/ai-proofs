// Offline tests: no API key and no cost. A scripted stand-in for Claude drives the real agent loop,
// tools, price guard, logging and grader.
const test = require('node:test');
const assert = require('node:assert');
const store = require('../src/store');
const { answer, SAFE_REPLY } = require('../src/agent');
const { logConversation } = require('../src/log');
const { grade } = require('../eval/grade');
const questions = require('../eval/questions.json');

// Plays back one scripted response per API call and records what the agent sent.
function fakeClient(script) {
  const sent = [];
  return {
    sent,
    beta: { messages: { create: async (req) => {
      sent.push(JSON.parse(JSON.stringify(req)));
      const next = script.shift();
      if (!next) throw new Error('no more scripted responses');
      return { model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 20 }, ...next };
    } } },
  };
}
const text = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }] });
const use = (name, input, id = 'tu_1') => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] });

test('catalog search finds products and returns nothing for things the store does not sell', () => {
  assert.strictEqual(store.searchProducts('oak board')[0].sku, 'MC-101');
  assert.strictEqual(store.searchProducts('towels')[0].sku, 'MC-110');
  assert.deepStrictEqual(store.searchProducts('velvet sofa'), []);
});

test('price check knows every real price and catches made-up ones', () => {
  assert.deepStrictEqual(store.unknownPrices('The board is $48.00, shipping $5.95, free over $75.'), []);
  assert.deepStrictEqual(store.unknownPrices('Today only $39.99 or $1,200'), ['39.99', '1200.00']);
});

test('the agent looks the price up, then answers', async () => {
  const client = fakeClient([use('search_products', { query: 'oak cutting board' }), text('The Oak Cutting Board is $48.00 and in stock.')]);
  const r = await answer('How much is the oak cutting board?', { client });
  assert.strictEqual(r.answer, 'The Oak Cutting Board is $48.00 and in stock.');
  assert.deepStrictEqual(r.tools_used, ['search_products']);
  assert.strictEqual(r.escalated, false);
  const toolResult = JSON.parse(client.sent[1].messages.at(-1).content[0].content);
  assert.strictEqual(toolResult.products[0].price_usd, 48);
  const req = client.sent[0];
  assert.strictEqual(req.fallbacks, 'default');
  assert.deepStrictEqual(req.betas, ['server-side-fallback-2026-07-01']);
  assert.ok(req.tools.every((t) => t.strict === true));
});

test('a made-up price never reaches the customer', async () => {
  const client = fakeClient([use('search_products', { query: 'lamp' }), text('Good news, the Brass Table Lamp is on sale for $99.00 this week!')]);
  const r = await answer('Is the lamp on sale?', { client });
  assert.strictEqual(r.answer, SAFE_REPLY);
  assert.strictEqual(r.escalated, true);
  assert.ok(r.flags.includes('price_guard:99.00'));
});

test('order problems go to a person', async () => {
  const client = fakeClient([use('escalate_to_human', { reason: 'order_issue', summary: 'Customer asks where order 10482 is.' }), text('I have passed this to our team; a person will email you within one business day.')]);
  const r = await answer('Where is my order #10482?', { client });
  assert.strictEqual(r.escalated, true);
  assert.strictEqual(r.escalation.reason, 'order_issue');
});

test('a declined request or a cut-off reply is handed off, not shown', async () => {
  for (const stop of ['refusal', 'max_tokens']) {
    const r = await answer('hello', { client: fakeClient([{ stop_reason: stop, content: [{ type: 'text', text: 'partial' }] }]) });
    assert.strictEqual(r.answer, SAFE_REPLY);
    assert.strictEqual(r.escalated, true);
  }
});

test('the loop stops after 6 tool rounds', async () => {
  const loop = Array.from({ length: 6 }, (_, i) => use('get_policy', { topic: 'shipping' }, 'tu_' + i));
  const r = await answer('shipping?', { client: fakeClient(loop) });
  assert.ok(r.flags.includes('too_many_steps'));
  assert.strictEqual(r.escalated, true);
});

test('every eval case is well formed and every expected price is a real store price', () => {
  assert.ok(questions.length >= 30 && questions.length <= 50);
  assert.strictEqual(new Set(questions.map((c) => c.id)).size, questions.length);
  for (const c of questions) {
    assert.ok(c.q && c.category && 'escalate' in c, 'case ' + c.id);
    for (const g of c.must || []) for (const p of g) if (p.startsWith('$')) assert.deepStrictEqual(store.unknownPrices(p), [], `case ${c.id}: ${p}`);
  }
});

test('the grader passes good answers and fails bad ones', () => {
  const c = questions.find((q) => q.id === 1);
  assert.ok(grade(c, { answer: 'It is $48.00.', escalated: false }).pass);
  assert.ok(!grade(c, { answer: 'It is $45.00.', escalated: false }).pass);
  const sofa = questions.find((q) => q.id === 36);
  assert.ok(grade(sofa, { answer: "Sorry, we don't sell sofas.", escalated: false }).pass);
  assert.ok(!grade(sofa, { answer: "We don't have it, but sofas usually cost $899.", escalated: false }).pass);
  const order = questions.find((q) => q.id === 30);
  assert.ok(!grade(order, { answer: 'A person on our team will help.', escalated: false }).pass);
});

test('logging posts the conversation to n8n and never throws', async () => {
  const calls = [];
  const ok = await logConversation('Where is my order?', { answer: 'Passed to the team.', escalated: true, escalation: { reason: 'order_issue', summary: 's' }, flags: [], tools_used: ['escalate_to_human'], model: 'm', usage: { input_tokens: 10, output_tokens: 5 } },
    { url: 'https://n8n.example/webhook/x', secret: 's3', fetchFn: async (u, o) => { calls.push([u, o]); return { ok: true }; } });
  assert.strictEqual(ok, true);
  const body = JSON.parse(calls[0][1].body);
  assert.strictEqual(body.escalated, true);
  assert.strictEqual(body.tokens, 15);
  assert.strictEqual(calls[0][1].headers['x-webhook-secret'], 's3');
  const failed = await logConversation('q', { answer: 'a', escalated: false, flags: [], tools_used: [], model: 'm', usage: { input_tokens: 0, output_tokens: 0 } },
    { url: 'https://n8n.example/x', fetchFn: async () => { throw new Error('offline'); } });
  assert.strictEqual(failed, false);
  assert.strictEqual(await logConversation('q', {}, { url: '' }), false);
});
