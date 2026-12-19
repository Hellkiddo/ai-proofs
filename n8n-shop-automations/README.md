# n8n shop automations

Five n8n workflows for online shops and booking businesses. No AI inside, so they cost nothing
per run apart from the SMS itself.

| Workflow | What happens | Why it pays |
|---|---|---|
| **1 · COD order confirmation** | New order → SMS with a confirm link → buyer taps *Yes* or *No* → owner told on Telegram. One reminder after 2 hours, then a call list of orders nobody confirmed. | Fewer fake orders and fewer parcels that come back unpaid. |
| **2 · Abandoned cart reminder** | Checkout started, no order after an hour → one SMS with the cart link. Telegram says when a reminded cart turns into an order. | Some of the people who left come back. You see exactly how many. |
| **3 · Daily sales report** | Every night Telegram gets orders, sales, deliveries, returns, return rate and profit, compared with yesterday. | The owner knows the day without opening five apps. |
| **4 · Review request** | Two days after delivery, one SMS with your review link. | Happy buyers leave reviews they would otherwise forget. |
| **5 · Appointment reminders** | Booking → confirmation SMS. Reminder the day before and 2 hours before. Moves and cancellations send an SMS too. | Fewer no-shows for clinics, salons and tutors. |

## Rules built in

- **Never at night.** No reminder SMS between 9 PM and 9 AM (Dhaka); they wait for the morning.
- **Never twice.** One reminder per order or cart; one cart SMS per phone per week; one review request per phone per month; none after a return.
- **Links only to your own site.** A cart link on any other domain is refused, so the workflow cannot be used to send spam links.
- **Opening a link changes nothing.** Phones preview links; only the *Yes* / *No* button confirms an order, and only once.
- **Test mode is on by default.** Every SMS goes to the owner's Telegram instead of the customer, with its length in SMS parts. Turn it off when you are happy.
- **A failed SMS is not silent.** If the gateway fails twice, the owner gets the message on Telegram so they can call.
- **Little data kept.** Phone numbers are masked in Telegram (`017•••••456`), successful runs are not saved in n8n's history, and stored orders, carts and bookings are dropped after a few days.

## How the shop talks to it

The shop (Bouni, WooCommerce, Shopify or your own site) posts JSON to these webhooks, with the
shared secret in a header (n8n credential *Shop webhook secret*):

| Webhook | Body |
|---|---|
| `POST /webhook/shop/order-created` | `{ order_id, name, phone, total }` |
| `POST /webhook/shop/checkout-started` | `{ cart_id, name, phone, total, cart_url }` |
| `POST /webhook/shop/order-placed` | `{ cart_id }` or `{ phone }` |
| `POST /webhook/shop/order-event` | `{ type: created / delivered / returned / cancelled, order_id, total, cost? }` |
| `POST /webhook/shop/order-delivered` | `{ order_id, name, phone }` |
| `POST /webhook/shop/order-returned` | `{ order_id }` |
| `POST /webhook/book/new` | `{ booking_id, name, phone, service, starts_at: "2026-12-21T16:30:00+06:00" }` |
| `POST /webhook/book/cancel` | `{ booking_id }` |

Every webhook answers `{ ok: true }`, or `400` with the reason when a field is missing or wrong.
Sending the same order or event twice does nothing the second time.

## Set up

1. `cp settings.example.json settings.json` and fill it in: shop name and site, your n8n address,
   Telegram chat id, SMS sender id, review link, language (`en` or `bn`).
2. `npm test` (builds the workflows and runs the tests).
3. In n8n, import the files in `workflows/` and create three credentials:
   *Shop webhook secret* (Header Auth), *Telegram bot*, *SMS gateway key* (Query Auth, e.g. `api_key`).
4. Activate the workflows. Stored orders and carts live in the workflow's static data, which n8n
   keeps only for **active** workflows, not when you press *Test workflow*.
5. Watch a few days in test mode, then set `"testMode": false` and rebuild.

The *Send SMS* node posts `number`, `senderid`, `type`, `message` to the gateway URL in settings,
the format used by common Bangladeshi bulk-SMS gateways. For another gateway, change those four
field names in that one node.

## Tests

```bash
npm test
```

16 tests run the real Code-node scripts from the built workflow files, with the clock set by the
test: duplicate orders, wrong confirm tokens, link previews, night-time hold, weekly and monthly
limits, returns, moved and cancelled bookings, missing cost in the report, escaped HTML, Bangla text.

**What has not been checked yet:** importing these files into a running n8n, a real SMS gateway and
a real Telegram bot. Those need the shop's own accounts and are done during setup, in test mode first.
