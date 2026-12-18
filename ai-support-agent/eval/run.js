// Live eval: asks the real agent all 40 questions and grades every answer.
// This calls the Claude API and costs money (roughly a few US cents for the whole set at low effort).
//   node eval/run.js            all questions
//   node eval/run.js 1 20 30    only these ids
const fs = require('fs');
const path = require('path');
const { answer } = require('../src/agent');
const { grade } = require('./grade');

(async () => {
  const all = require('./questions.json');
  const only = process.argv.slice(2).map(Number);
  const cases = only.length ? all.filter((c) => only.includes(c.id)) : all;
  const rows = [];
  let tokensIn = 0, tokensOut = 0;
  for (const c of cases) {
    let r;
    try { r = await answer(c.q); } catch (e) { r = { answer: 'ERROR: ' + e.message, escalated: false, flags: ['error'], tools_used: [], usage: {} }; }
    tokensIn += r.usage.input_tokens || 0; tokensOut += r.usage.output_tokens || 0;
    const g = grade(c, r);
    rows.push({ id: c.id, category: c.category, question: c.q, answer: r.answer, escalated: r.escalated, flags: r.flags, tools: r.tools_used, ...g });
    console.log(`${g.pass ? 'PASS' : 'FAIL'}  #${c.id} [${c.category}] ${c.q}`);
    if (!g.pass) console.log('      ' + g.problems.join('; ') + '\n      answer: ' + r.answer.replace(/\n/g, ' '));
  }
  const passed = rows.filter((r) => r.pass).length;
  const byCat = {};
  for (const r of rows) { byCat[r.category] = byCat[r.category] || [0, 0]; byCat[r.category][1]++; if (r.pass) byCat[r.category][0]++; }
  const made = rows.filter((r) => r.problems.some((p) => p.startsWith('made-up price'))).length;
  const guarded = rows.filter((r) => r.flags.some((f) => f.startsWith('price_guard'))).length;
  console.log(`\nAccuracy: ${passed}/${rows.length} (${Math.round((passed / rows.length) * 100)}%)`);
  for (const [k, [p, n]] of Object.entries(byCat)) console.log(`  ${k.padEnd(9)} ${p}/${n}`);
  console.log(`Made-up prices that reached the customer: ${made}`);
  console.log(`Replies the price guard held back: ${guarded}`);
  console.log(`Tokens: ${tokensIn} in, ${tokensOut} out`);
  const file = path.join(__dirname, `results-${new Date().toISOString().slice(0, 10)}.json`);
  fs.writeFileSync(file, JSON.stringify({ model: process.env.SUPPORT_MODEL || 'claude-opus-5-5', date: new Date().toISOString(), passed, total: rows.length, rows }, null, 2));
  console.log('Saved ' + path.relative(process.cwd(), file));
  process.exitCode = passed === rows.length ? 0 : 1;
})();
