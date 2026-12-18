// Sends each conversation to an n8n webhook (n8n/support-log.json writes it to a Google Sheet and
// pings Telegram when a person is needed). Logging never breaks a reply: failures are only printed.
async function logConversation(question, result, { url = process.env.N8N_WEBHOOK_URL, secret = process.env.N8N_WEBHOOK_SECRET, fetchFn = fetch } = {}) {
  if (!url) return false;
  const body = {
    time: new Date().toISOString(),
    question: String(question).slice(0, 2000),
    answer: result.answer,
    escalated: result.escalated,
    reason: result.escalation?.reason || '',
    summary: result.escalation?.summary || '',
    flags: result.flags.join(' '),
    tools: result.tools_used.join(' '),
    model: result.model,
    tokens: result.usage.input_tokens + result.usage.output_tokens,
  };
  try {
    const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { 'x-webhook-secret': secret } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    if (!r.ok) console.error('n8n log failed:', r.status);
    return r.ok;
  } catch (e) {
    console.error('n8n log failed:', e.message);
    return false;
  }
}

module.exports = { logConversation };
