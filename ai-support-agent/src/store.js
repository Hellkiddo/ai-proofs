// The store's facts, and the checks that keep the agent honest about them.
const data = require('../data/store.json');

const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2);

/** Products whose name or details share a word with the query (singular and plural both match). */
function searchProducts(query) {
  const q = words(query).map((w) => w.replace(/s$/, ''));
  if (!q.length) return [];
  return data.products
    .map((p) => {
      const hay = words(p.name + ' ' + p.details).map((w) => w.replace(/s$/, ''));
      return { p, score: q.filter((w) => hay.includes(w)).length };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ p }) => ({ sku: p.sku, name: p.name, price_usd: p.price, in_stock: p.in_stock, details: p.details }));
}

const POLICY_TOPICS = Object.keys(data.policies);
const getPolicy = (topic) => data.policies[topic] || null;

/** Every dollar amount the store really uses. Anything else in an answer is made up. */
const ALLOWED = new Set([...data.products.map((p) => p.price), ...data.extra_prices].map((n) => n.toFixed(2)));

/** Dollar amounts in a reply that are not real store prices. */
function unknownPrices(text) {
  const found = [...String(text).matchAll(/\$\s?(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/g)].map((m) => Number(m[1].replace(/,/g, '')).toFixed(2));
  return [...new Set(found.filter((n) => !ALLOWED.has(n)))];
}

module.exports = { data, searchProducts, getPolicy, POLICY_TOPICS, unknownPrices };
