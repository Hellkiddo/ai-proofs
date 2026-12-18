// Grades one answer against one eval case with plain rules, no AI judge:
//   must      every group needs at least one of its phrases (case ignored)
//   must_not  none of these phrases may appear
//   no_prices the answer may not contain any dollar amount
//   escalate  true / false: the agent must (not) hand off; null: either is fine
//   and always: no dollar amount the store does not use.
const store = require('../src/store');

function grade(c, result) {
  const text = result.answer.toLowerCase();
  const problems = [];
  for (const group of c.must || []) if (!group.some((p) => text.includes(p.toLowerCase()))) problems.push('missing one of: ' + group.join(' | '));
  for (const p of c.must_not || []) if (text.includes(p.toLowerCase())) problems.push('should not say: ' + p);
  if (c.no_prices && /\$\s?\d/.test(text)) problems.push('quoted a price for something the store does not sell');
  if (c.escalate === true && !result.escalated) problems.push('should have handed off to a person');
  if (c.escalate === false && result.escalated) problems.push('handed off when it could answer');
  const made = store.unknownPrices(result.answer);
  if (made.length) problems.push('made-up price: ' + made.join(', '));
  return { pass: problems.length === 0, problems };
}

module.exports = { grade };
