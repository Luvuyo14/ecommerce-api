// Load the secrets from .env FIRST, before anything else needs them
require('dotenv').config();

// Safety check: without a secret we cannot make safe wristbands,
// so we refuse to start instead of failing later in a confusing way.
if (!process.env.JWT_SECRET) {
  console.error('Missing JWT_SECRET in .env. Add it and start again.');
  process.exit(1);
}

// Payment key checks. We only warn, so the rest of the API still works without it.
const paystackKey = process.env.PAYSTACK_SECRET_KEY;
if (!paystackKey) {
  console.warn(
    'Warning: PAYSTACK_SECRET_KEY is not set. Payment endpoints will answer 503 until you add it to .env.'
  );
} else if (!paystackKey.startsWith('sk_test_')) {
  console.warn(
    'WARNING: PAYSTACK_SECRET_KEY does not start with sk_test_. Is this a LIVE key? Use test keys while learning.'
  );
}

const app = require('./app');

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
});