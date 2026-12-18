// Talk to the agent in the terminal. Uses the Claude API (costs a little per message).
const readline = require('readline');
const { answer } = require('./agent');
const { logConversation } = require('./log');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const history = [];
console.log('Maple & Co. support. Type a question, or "exit".');
const ask = () => rl.question('\nYou: ', async (q) => {
  if (!q.trim() || q.trim() === 'exit') return rl.close();
  try {
    const r = await answer(q, { history });
    history.push({ role: 'user', content: q }, { role: 'assistant', content: r.answer });
    console.log('Bot: ' + r.answer + (r.escalated ? '\n     [handed to a person: ' + r.escalation.reason + ']' : ''));
    await logConversation(q, r);
  } catch (e) { console.error('Error: ' + e.message); }
  ask();
});
ask();
