// Logic for the five shop automations. build.js copies these functions into the workflows'
// Code nodes, and test/ runs the built Code nodes, so what is tested is what runs in n8n.
// Every function must stand alone: it may use only its arguments and the other functions here.

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// ---------- time (Dhaka is UTC+6 all year) ----------

function dhaka(now) {
  const d = new Date(now + 6 * HOUR);
  return { day: d.toISOString().slice(0, 10), hour: d.getUTCHours(), minute: d.getUTCMinutes(), date: d };
}

// "21 Dec, 4:30 PM" in Dhaka time.
function fmtDhaka(ts) {
  const d = new Date(ts + 6 * 3600 * 1000);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  let h = d.getUTCHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${d.getUTCDate()} ${mon}, ${h}:${String(d.getUTCMinutes()).padStart(2, '0')} ${ap}`;
}

// No SMS to customers late at night or early in the morning.
function quiet(now, S) {
  const h = dhaka(now).hour;
  return S.quietFrom > S.quietTo ? (h >= S.quietFrom || h < S.quietTo) : (h >= S.quietFrom && h < S.quietTo);
}

// ---------- input ----------

// A Bangladeshi mobile number as 8801XXXXXXXXX, or null.
function normPhone(raw) {
  const d = String(raw == null ? '' : raw).replace(/[\s\-().]/g, '').replace(/^\+/, '');
  const m = d.match(/^(?:88)?(01[3-9]\d{8})$/);
  return m ? '88' + m[1] : null;
}

// 8801712345456 -> 017•••••456 (for alerts, so full numbers do not sit in chat history).
function maskPhone(p) {
  const n = String(p || '').replace(/^88/, '');
  return n.length === 11 ? n.slice(0, 3) + '•••••' + n.slice(8) : '?';
}

function clean(s, max) {
  return String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanId(s) {
  const v = String(s == null ? '' : s).trim();
  return /^[A-Za-z0-9_\-#]{1,40}$/.test(v) ? v.replace(/^#/, '') : null;
}

function amount(v) {
  const t = String(v == null ? '' : v).replace(/[,৳\s]|Tk/gi, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 && n < 1e8 ? Math.round(n) : null;
}

function money(n, lang) {
  const s = Math.round(n).toLocaleString('en-US');
  return lang === 'bn' ? '৳' + s : 'Tk ' + s;
}

// A link we are willing to put in an SMS: https, and on the shop's own site.
function okLink(url, base) {
  const u = String(url || '').trim();
  if (!/^https:\/\/[^\s<>"]+$/.test(u) || u.length > 200) return null;
  const host = (x) => x.replace(/^https:\/\//, '').split(/[/?#]/)[0].toLowerCase().replace(/^www\./, '');
  return host(u) === host(base) ? u : null;
}

// ---------- SMS ----------

// How many SMS parts a text costs: Bangla (Unicode) fits 70 per part, plain English 160.
function smsParts(text) {
  const t = String(text);
  const gsm = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà]*$/.test(t);
  const len = gsm ? t.length : Array.from(t).length;
  const [one, many] = gsm ? [160, 153] : [70, 67];
  return len <= one ? 1 : Math.ceil(len / many);
}

// Messages to send. In test mode an SMS goes to the owner's Telegram instead, so nothing reaches
// a customer and nothing is paid for until the shop is ready.
function sms(to, text, S) {
  if (S.testMode) return { channel: 'telegram', chatId: S.telegramChatId, text: `🧪 SMS to ${maskPhone(to)} (${smsParts(text)} part):\n${text}` };
  return { channel: 'sms', to, text, chatId: S.telegramChatId };
}

function tg(text, S) {
  return { channel: 'telegram', chatId: S.telegramChatId, text };
}

// What a webhook answers, plus the messages to send.
function reply(code, body, outbox) {
  return { code, body, outbox: outbox || [] };
}

// Forget entries older than maxAge so the stored data stays small.
function prune(map, field, maxAge, now) {
  for (const k of Object.keys(map)) if (!(now - map[k][field] < maxAge)) delete map[k];
}

// ---------- 1. COD order confirmation ----------

function newOrder(body, token, sd, S, now) {
  sd.orders = sd.orders || {};
  const id = cleanId(body && body.order_id);
  const phone = normPhone(body && body.phone);
  const total = amount(body && body.total);
  const name = clean(body && body.name, 40);
  if (!id || total == null) return reply(400, { ok: false, error: 'order_id and total are required' });
  if (sd.orders[id]) return reply(200, { ok: true, duplicate: true });
  if (!phone) {
    return reply(200, { ok: true, sms: false }, [tg(`⚠️ Order #${id} (${money(total, S.language)}) has no valid mobile number. Call or check before shipping.`, S)]);
  }
  sd.orders[id] = { at: now, name, phone, total, token: String(token), state: 'waiting', reminded: false, flagged: false };
  prune(sd.orders, 'at', 7 * DAY, now);
  const link = `${S.n8nUrl}webhook/shop/confirm?o=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
  return reply(200, { ok: true, sms: true }, [sms(phone, codText(id, total, link, S), S)]);
}

function codText(id, total, link, S) {
  return S.language === 'bn'
    ? `${S.shopName}: অর্ডার #${id} (${money(total, 'bn')}) কনফার্ম করুন: ${link}`
    : `${S.shopName}: please confirm order #${id} (${money(total, 'en')}, cash on delivery): ${link}`;
}

// The page the buyer sees from the SMS link. Opening the link changes nothing (phones preview
// links); only the button does.
function confirmPage(query, sd, S, now) {
  const orders = sd.orders || {};
  const id = cleanId(query && query.o);
  const o = id && orders[id];
  const bn = S.language === 'bn';
  const t = (en, b) => (bn ? b : en);
  if (!o || String(query.t || '') !== o.token) {
    return { html: page(S, t('Link not valid', 'লিংকটা ঠিক নেই'), t('This link is old or wrong. Please call the shop.', 'লিংকটা পুরনো বা ভুল। দোকানে ফোন করুন।')), outbox: [] };
  }
  const what = `#${id} · ${money(o.total, S.language)}`;
  const a = String(query.a || '');
  if (o.state === 'waiting' && (a === 'yes' || a === 'no')) {
    o.state = a === 'yes' ? 'confirmed' : 'cancelled';
    o.answeredAt = now;
    const alert = a === 'yes'
      ? `✅ Order ${what} confirmed by ${o.name || 'the buyer'} (${maskPhone(o.phone)}). Ready to ship.`
      : `❌ Order ${what} cancelled by ${o.name || 'the buyer'} (${maskPhone(o.phone)}). Do not ship.`;
    return { html: stateHtml(o, what, S), outbox: [tg(alert, S)] };
  }
  if (o.state !== 'waiting') return { html: stateHtml(o, what, S), outbox: [] };
  const base = `?o=${encodeURIComponent(id)}&t=${encodeURIComponent(o.token)}`;
  return {
    html: page(S, t(`Order ${what}`, `অর্ডার ${what}`), t('Cash on delivery. Is this your order?', 'ক্যাশ অন ডেলিভারি। এটা কি আপনার অর্ডার?'),
      `<a class="b y" href="${base}&a=yes">${t('Yes, send it', 'হ্যাঁ, পাঠান')}</a><a class="b n" href="${base}&a=no">${t('No, cancel', 'না, বাতিল')}</a>`),
    outbox: [],
  };
}

function stateHtml(o, what, S) {
  const bn = S.language === 'bn';
  return o.state === 'confirmed'
    ? page(S, bn ? 'ধন্যবাদ! অর্ডার কনফার্ম হয়েছে' : 'Thank you! Order confirmed', bn ? `${what} শীঘ্রই পাঠানো হবে।` : `${what} will be on its way soon.`)
    : page(S, bn ? 'অর্ডার বাতিল হয়েছে' : 'Order cancelled', bn ? `${what} পাঠানো হবে না।` : `${what} will not be sent.`);
}

function page(S, title, text, buttons) {
  const e = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">` +
    `<title>${e(S.shopName)}</title><style>body{font-family:system-ui,sans-serif;background:#f1f5f9;margin:0;padding:24px;display:grid;place-items:center;min-height:80vh}` +
    `.c{background:#fff;border-radius:16px;padding:24px;max-width:380px;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.08)}h1{font-size:20px}p{color:#475569}` +
    `.b{display:block;margin:10px 0;padding:13px;border-radius:10px;font-weight:700;text-decoration:none}.y{background:#059669;color:#fff}.n{background:#fee2e2;color:#b91c1c}</style></head>` +
    `<body><div class="c"><p><b>${e(S.shopName)}</b></p><h1>${e(title)}</h1><p>${e(text)}</p>${buttons || ''}</div></body></html>`;
}

// Every 30 minutes: one reminder SMS, then a call list for orders nobody confirmed.
function codCheck(sd, S, now) {
  sd.orders = sd.orders || {};
  const out = [];
  const call = [];
  for (const [id, o] of Object.entries(sd.orders)) {
    if (o.state !== 'waiting') continue;
    const age = now - o.at;
    if (!o.reminded && age >= S.cod.remindAfterH * HOUR && !quiet(now, S)) {
      o.reminded = true;
      const link = `${S.n8nUrl}webhook/shop/confirm?o=${encodeURIComponent(id)}&t=${encodeURIComponent(o.token)}`;
      out.push(sms(o.phone, codText(id, o.total, link, S), S));
    }
    if (!o.flagged && age >= S.cod.flagAfterH * HOUR) {
      o.flagged = true;
      call.push(`#${id} · ${o.name || '?'} · ${maskPhone(o.phone)} · ${money(o.total, S.language)}`);
    }
  }
  if (call.length) out.push(tg(`📞 Not confirmed yet, call before shipping:\n${call.join('\n')}`, S));
  prune(sd.orders, 'at', 7 * DAY, now);
  return out;
}

// ---------- 2. Abandoned cart ----------

function cartStarted(body, sd, S, now) {
  sd.carts = sd.carts || {};
  const id = cleanId(body && body.cart_id);
  const phone = normPhone(body && body.phone);
  const total = amount(body && body.total);
  const url = okLink(body && body.cart_url, S.shopUrl);
  if (!id || !phone || total == null || !url) return reply(400, { ok: false, error: 'cart_id, phone, total and a cart_url on the shop site are required' });
  const old = sd.carts[id];
  if (old && old.ordered) return reply(200, { ok: true, ordered: true });
  sd.carts[id] = { at: old ? old.at : now, seen: now, phone, total, url, name: clean(body.name, 40), reminded: old ? old.reminded : false, ordered: false };
  prune(sd.carts, 'seen', 3 * DAY, now);
  return reply(200, { ok: true });
}

function cartOrdered(body, sd, S, now) {
  sd.carts = sd.carts || {};
  const id = cleanId(body && body.cart_id);
  const phone = normPhone(body && body.phone);
  const hits = Object.entries(sd.carts).filter(([k, c]) => !c.ordered && (k === id || (phone && c.phone === phone)));
  if (!hits.length) return reply(200, { ok: true, matched: 0 });
  const out = [];
  for (const [k, c] of hits) {
    c.ordered = true;
    c.orderedAt = now;
    if (c.reminded) out.push(tg(`🎉 Cart won back: ${c.name || maskPhone(c.phone)} ordered ${money(c.total, S.language)} after the reminder.`, S));
  }
  return reply(200, { ok: true, matched: hits.length }, out);
}

// Every 15 minutes: one reminder per cart, at most one per phone per week, never at night.
function cartCheck(sd, S, now) {
  sd.carts = sd.carts || {};
  sd.sentTo = sd.sentTo || {};
  const out = [];
  if (quiet(now, S)) return out;
  for (const c of Object.values(sd.carts)) {
    if (c.ordered || c.reminded) continue;
    const idle = now - c.seen;
    if (idle < S.cart.afterMin * 60 * 1000 || idle > S.cart.maxAgeH * HOUR) continue;
    const last = sd.sentTo[c.phone] || 0;
    if (now - last < S.cart.perPhoneDays * DAY) continue;
    c.reminded = true;
    c.remindedAt = now;
    sd.sentTo[c.phone] = now;
    const text = S.language === 'bn'
      ? `${S.shopName}: আপনার কার্টে ${money(c.total, 'bn')} এর পণ্য রয়ে গেছে। অর্ডার শেষ করুন: ${c.url}`
      : `${S.shopName}: you left items worth ${money(c.total, 'en')} in your cart. Finish your order: ${c.url}`;
    out.push(sms(c.phone, text, S));
  }
  for (const p of Object.keys(sd.sentTo)) if (now - sd.sentTo[p] > 30 * DAY) delete sd.sentTo[p];
  prune(sd.carts, 'seen', 3 * DAY, now);
  return out;
}

// ---------- 3. Daily sales report ----------

const EVENT_TYPES = ['created', 'delivered', 'returned', 'cancelled'];

function emptyDay() {
  return { orders: 0, sales: 0, delivered: 0, deliveredSales: 0, profit: 0, costKnown: 0, returned: 0, cancelled: 0 };
}

function orderEvent(body, sd, S, now) {
  sd.days = sd.days || {};
  sd.seen = sd.seen || {};
  const type = String(body && body.type || '');
  const id = cleanId(body && body.order_id);
  const total = amount(body && body.total);
  if (!EVENT_TYPES.includes(type) || !id || total == null) return reply(400, { ok: false, error: `type (${EVENT_TYPES.join('/')}), order_id and total are required` });
  const key = type + ':' + id;
  if (sd.seen[key]) return reply(200, { ok: true, duplicate: true });
  sd.seen[key] = now;
  const day = dhaka(now).day;
  const d = sd.days[day] = sd.days[day] || emptyDay();
  if (type === 'created') { d.orders += 1; d.sales += total; }
  if (type === 'delivered') {
    d.delivered += 1;
    d.deliveredSales += total;
    const cost = amount(body.cost);
    if (cost != null) { d.profit += total - cost; d.costKnown += 1; }
  }
  if (type === 'returned') d.returned += 1;
  if (type === 'cancelled') d.cancelled += 1;
  for (const k of Object.keys(sd.seen)) if (now - sd.seen[k] > 40 * DAY) delete sd.seen[k];
  for (const k of Object.keys(sd.days)) if (k < dhaka(now - 40 * DAY).day) delete sd.days[k];
  return reply(200, { ok: true });
}

function salesReport(sd, S, now) {
  const days = sd.days || {};
  const today = dhaka(now).day;
  const d = days[today] || emptyDay();
  const y = days[dhaka(now - DAY).day];
  const L = S.language === 'bn'
    ? { orders: 'অর্ডার', delivered: 'ডেলিভারি', returned: 'রিটার্ন', cancelled: 'বাতিল', rate: 'রিটার্ন রেট', profit: 'ডেলিভারি হওয়া অর্ডারে লাভ', vs: 'গতকালের চেয়ে', none: 'আজ কোনো অর্ডার আসেনি।', noCost: 'লাভ দেখতে অর্ডারের সাথে cost পাঠান।' }
    : { orders: 'Orders', delivered: 'Delivered', returned: 'Returned', cancelled: 'Cancelled', rate: 'Return rate', profit: 'Profit on delivered', vs: 'vs yesterday', none: 'No orders today.', noCost: 'Send cost with delivered orders to see profit.' };
  const lines = [`📊 ${S.shopName} · ${fmtDhaka(now).split(',')[0]}`];
  if (!d.orders && !d.delivered && !d.returned && !d.cancelled) return [tg(lines[0] + '\n' + L.none, S)];
  let change = '';
  if (y && y.sales > 0) {
    const pct = Math.round(((d.sales - y.sales) / y.sales) * 100);
    change = `  ${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}% ${L.vs}`;
  }
  lines.push(`${L.orders}: ${d.orders} (${money(d.sales, S.language)})${change}`);
  lines.push(`${L.delivered}: ${d.delivered} (${money(d.deliveredSales, S.language)})`);
  lines.push(`${L.returned}: ${d.returned} · ${L.cancelled}: ${d.cancelled}`);
  if (d.delivered + d.returned > 0) lines.push(`${L.rate}: ${Math.round((d.returned / (d.delivered + d.returned)) * 100)}%`);
  if (d.delivered > 0) lines.push(d.costKnown === d.delivered ? `${L.profit}: ${money(d.profit, S.language)}` : L.noCost);
  return [tg(lines.join('\n'), S)];
}

// ---------- 4. Review request ----------

function delivered(body, sd, S, now) {
  sd.reviews = sd.reviews || {};
  const id = cleanId(body && body.order_id);
  const phone = normPhone(body && body.phone);
  if (!id || !phone) return reply(400, { ok: false, error: 'order_id and phone are required' });
  if (!sd.reviews[id]) sd.reviews[id] = { at: now, phone, name: clean(body.name, 30), sent: false, returned: false };
  prune(sd.reviews, 'at', 10 * DAY, now);
  return reply(200, { ok: true });
}

function returned(body, sd) {
  sd.reviews = sd.reviews || {};
  const id = cleanId(body && body.order_id);
  if (id && sd.reviews[id]) sd.reviews[id].returned = true;
  return reply(200, { ok: true });
}

// Every hour: ask once, a set time after delivery, never twice to one phone within a month,
// never after a return.
function reviewCheck(sd, S, now) {
  sd.reviews = sd.reviews || {};
  sd.asked = sd.asked || {};
  const out = [];
  if (quiet(now, S)) return out;
  for (const [id, r] of Object.entries(sd.reviews)) {
    if (r.sent || r.returned) continue;
    const age = now - r.at;
    if (age < S.review.afterH * HOUR || age > S.review.afterH * HOUR + 2 * DAY) continue;
    if (now - (sd.asked[r.phone] || 0) < S.review.perPhoneDays * DAY) { r.sent = 'skipped'; continue; }
    r.sent = true;
    sd.asked[r.phone] = now;
    const hi = r.name && /^[A-Za-z .]+$/.test(r.name) ? ', ' + r.name.split(' ')[0] : '';
    const text = S.language === 'bn'
      ? `${S.shopName}: অর্ডার #${id} এর জন্য ধন্যবাদ! ছোট একটা রিভিউ দিলে খুব উপকার হয়: ${S.review.url}`
      : `${S.shopName}: thanks for your order #${id}${hi}! A short review helps us a lot: ${S.review.url}`;
    out.push(sms(r.phone, text, S));
  }
  for (const p of Object.keys(sd.asked)) if (now - sd.asked[p] > 60 * DAY) delete sd.asked[p];
  prune(sd.reviews, 'at', 10 * DAY, now);
  return out;
}

// ---------- 5. Appointment reminders ----------

function newBooking(body, sd, S, now) {
  sd.bookings = sd.bookings || {};
  const id = cleanId(body && body.booking_id);
  const phone = normPhone(body && body.phone);
  const start = Date.parse(String(body && body.starts_at || ''));
  const service = clean(body && body.service, 40);
  if (!id || !phone || !Number.isFinite(start) || !/[zZ]|[+-]\d\d:?\d\d$/.test(String(body.starts_at))) {
    return reply(400, { ok: false, error: 'booking_id, phone and starts_at with a time zone (e.g. 2026-12-21T16:30:00+06:00) are required' });
  }
  if (start <= now) return reply(400, { ok: false, error: 'starts_at is in the past' });
  const old = sd.bookings[id];
  const moved = old && old.start !== start && !old.cancelled;
  if (old && !moved) return reply(200, { ok: true, duplicate: true });
  sd.bookings[id] = { at: now, start, phone, service, name: clean(body.name, 30), r24: false, r2: false, cancelled: false };
  const when = fmtDhaka(start);
  const what = service || (S.language === 'bn' ? 'অ্যাপয়েন্টমেন্ট' : 'appointment');
  const text = S.language === 'bn'
    ? `${S.shopName}: ${what} ${moved ? 'নতুন সময়ে ' : ''}কনফার্ম, ${when}। বদলাতে ফোন করুন।`
    : `${S.shopName}: your ${what} is ${moved ? 'moved to' : 'booked for'} ${when}. Call us to change it.`;
  return reply(200, { ok: true, moved: !!moved }, [
    sms(phone, text, S),
    tg(`📅 ${moved ? 'Booking moved' : 'New booking'}: ${sd.bookings[id].name || maskPhone(phone)} · ${what} · ${when}`, S),
  ]);
}

function cancelBooking(body, sd, S) {
  sd.bookings = sd.bookings || {};
  const id = cleanId(body && body.booking_id);
  const b = id && sd.bookings[id];
  if (!b || b.cancelled) return reply(200, { ok: true, matched: 0 });
  b.cancelled = true;
  const when = fmtDhaka(b.start);
  const text = S.language === 'bn' ? `${S.shopName}: ${when} এর অ্যাপয়েন্টমেন্ট বাতিল হয়েছে।` : `${S.shopName}: your booking for ${when} is cancelled.`;
  return reply(200, { ok: true, matched: 1 }, [sms(b.phone, text, S), tg(`🚫 Booking cancelled: ${b.name || maskPhone(b.phone)} · ${when}`, S)]);
}

// Every 15 minutes: a reminder the day before (only if it was booked well ahead) and one 2 hours before.
function bookingCheck(sd, S, now) {
  sd.bookings = sd.bookings || {};
  const out = [];
  for (const b of Object.values(sd.bookings)) {
    if (b.cancelled || b.start <= now) continue;
    const left = b.start - now;
    const what = b.service || (S.language === 'bn' ? 'অ্যাপয়েন্টমেন্ট' : 'appointment');
    const time = fmtDhaka(b.start).split(', ')[1];
    if (S.booking.dayBefore && !b.r24 && left <= 24 * HOUR && left > 3 * HOUR && b.start - b.at > 26 * HOUR && !quiet(now, S)) {
      b.r24 = true;
      out.push(sms(b.phone, S.language === 'bn'
        ? `${S.shopName}: মনে করিয়ে দিচ্ছি, আগামীকাল ${time} এ ${what}।`
        : `${S.shopName}: reminder, your ${what} is tomorrow at ${time}.`, S));
    }
    if (S.booking.twoHours && !b.r2 && left <= 2 * HOUR && left > 30 * 60 * 1000 && b.start - b.at > 3 * HOUR) {
      b.r2 = true;
      out.push(sms(b.phone, S.language === 'bn'
        ? `${S.shopName}: আপনার ${what} আজ ${time} এ, ২ ঘণ্টা পর।`
        : `${S.shopName}: your ${what} is today at ${time}, in 2 hours.`, S));
    }
  }
  for (const [k, b] of Object.entries(sd.bookings)) if (now - b.start > 2 * DAY) delete sd.bookings[k];
  return out;
}

module.exports = {
  HOUR, DAY, EVENT_TYPES,
  dhaka, fmtDhaka, quiet, normPhone, maskPhone, clean, cleanId, amount, money, okLink, smsParts, sms, tg, reply, prune,
  newOrder, codText, confirmPage, stateHtml, page, codCheck,
  cartStarted, cartOrdered, cartCheck,
  emptyDay, orderEvent, salesReport,
  delivered, returned, reviewCheck,
  newBooking, cancelBooking, bookingCheck,
};
