const crypto = require('crypto');

const BASE_URL = 'https://api.paystack.co';
const TIMEOUT_MS = 15000; // give up after 15 seconds instead of waiting forever

// True when a secret key is present in .env
function isConfigured() {
  return Boolean(process.env.PAYSTACK_SECRET_KEY);
}

// Sends one request to Paystack and returns the "data" part of the answer.
// Throws an Error if Paystack says no. The error text never contains our key.
async function paystackRequest(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  let json = null;
  try {
    json = await response.json();
  } catch {
    // the answer was not JSON; handled below
  }

  if (!response.ok || !json || json.status !== true) {
    throw new Error(
      `Paystack request failed (${response.status}): ${json?.message ?? 'no message'}`
    );
  }

  return json.data;
}

// Asks Paystack to create a payment. Returns { authorization_url, access_code, reference }.
// Amounts are in cents (the smallest unit), exactly like our price_cents.
function initializeTransaction({ email, amountCents, reference, callbackUrl }) {
  const body = { email, amount: amountCents, reference };
  if (callbackUrl) body.callback_url = callbackUrl;

  return paystackRequest('/transaction/initialize', { method: 'POST', body });
}

// Asks Paystack: "what really happened with this reference?"
// Returns an object with status ("success", "failed", "abandoned"...), amount and more.
function verifyTransaction(reference) {
  return paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
}

// Checks that a webhook really came from Paystack.
// Paystack signs the RAW body with HMAC-SHA512, using our secret key.
function verifyWebhookSignature(rawBody, signature) {
  if (typeof signature !== 'string') return false;

  const expected = crypto
    .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)
    .update(rawBody)
    .digest('hex');

  const expectedBuffer = Buffer.from(expected, 'utf8');
  const receivedBuffer = Buffer.from(signature, 'utf8');

  // timingSafeEqual compares in constant time, so attackers cannot learn
  // anything from how fast we answer. It needs two buffers of equal length.
  return (
    expectedBuffer.length === receivedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

module.exports = {
  isConfigured,
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
};