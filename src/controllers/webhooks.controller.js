const pool = require('../config/db');
const {
  isConfigured,
  verifyTransaction,
  verifyWebhookSignature,
} = require('../services/paystack');
const { settlePayment } = require('../services/payments');

const REFERENCE_PATTERN = /^[A-Za-z0-9.=-]{1,100}$/;

// POST /webhooks/paystack
// Called by Paystack, never by our customers. "req.body" is the RAW bytes here
// (see app.js), because the signature is computed over the exact bytes Paystack sent.
async function paystackWebhook(req, res) {
  if (!isConfigured()) {
    return res.status(503).json({ message: 'Payments are not configured yet.' });
  }

  // 1. Is this really from Paystack? Check the signature BEFORE reading anything.
  const rawBody = req.body;
  const signature = req.headers['x-paystack-signature'];

  if (!Buffer.isBuffer(rawBody) || !verifyWebhookSignature(rawBody, signature)) {
    return res.status(401).json({ message: 'Invalid signature.' });
  }

  // 2. Now it is safe to read it.
  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ message: 'The body is not valid JSON.' });
  }

  // We only care about successful charges. For other events, say "thanks" and stop.
  // (Answering 200 tells Paystack not to send the message again.)
  if (event.event !== 'charge.success') {
    return res.json({ received: true });
  }

  const reference = event.data?.reference;
  if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) {
    return res.json({ received: true });
  }

  try {
    // 3. Is this one of OUR payments? If not, ignore it.
    const known = await pool.query('SELECT 1 FROM payments WHERE reference = $1', [reference]);
    if (known.rows.length === 0) {
      return res.json({ received: true });
    }

    // 4. Do not trust even a signed message blindly: ask Paystack directly,
    //    then use the SAME function as the verify endpoint.
    const transaction = await verifyTransaction(reference);
    const result = await settlePayment(reference, transaction);
    console.log(`Webhook for ${reference}: ${result.outcome}`);

    return res.json({ received: true });
  } catch (error) {
    // 500 tells Paystack "try again later", which is what we want for a temporary problem.
    console.error('Webhook error:', error.message);
    return res.status(500).json({ message: 'Could not process the webhook.' });
  }
}

module.exports = { paystackWebhook };