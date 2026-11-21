// Usage:
//   node scripts/send-webhook.js <reference>                    (properly signed)
//   node scripts/send-webhook.js <reference> --bad-signature    (signed with a wrong key)
// Run it from the project folder, so it can read .env.
require('dotenv').config();
const crypto = require('crypto');

const [reference, flag] = process.argv.slice(2);

if (!reference) {
  console.log('Usage: node scripts/send-webhook.js <reference> [--bad-signature]');
  process.exit(1);
}
if (!process.env.PAYSTACK_SECRET_KEY) {
  console.log('PAYSTACK_SECRET_KEY is missing from .env');
  process.exit(1);
}

// A very small "charge.success" message. Real ones carry more details,
// but our server only needs the reference (and then asks Paystack itself).
const body = JSON.stringify({ event: 'charge.success', data: { reference } });

const key = flag === '--bad-signature' ? 'a-wrong-key' : process.env.PAYSTACK_SECRET_KEY;
const signature = crypto.createHmac('sha512', key).update(body).digest('hex');

(async () => {
  const response = await fetch('http://localhost:3000/webhooks/paystack', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-paystack-signature': signature,
    },
    body,
  });
  console.log(response.status, await response.text());
})();