// Load the secrets from .env FIRST, before anything else needs them
require('dotenv').config();

// Safety check: without a secret we cannot make safe wristbands,
// so we refuse to start instead of failing later in a confusing way.
if (!process.env.JWT_SECRET) {
  console.error('Missing JWT_SECRET. Add it to .env (or to the hosting settings) and start again.');
  process.exit(1);
}

// On a hosting service the database address must come from DATABASE_URL.
// Without it the server would try "localhost", which does not exist there.
if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL) {
  console.error('Missing DATABASE_URL. Add it to the hosting settings and deploy again.');
  process.exit(1);
}

// Payment key checks. We only warn, so the rest of the API still works without it.
const paystackKey = process.env.PAYSTACK_SECRET_KEY;
if (!paystackKey) {
  console.warn(
    'Warning: PAYSTACK_SECRET_KEY is not set. Payment endpoints will answer 503 until you add it.'
  );
} else if (!paystackKey.startsWith('sk_test_')) {
  console.warn(
    'WARNING: PAYSTACK_SECRET_KEY does not start with sk_test_. Is this a LIVE key? Use test keys while learning.'
  );
}

const app = require('./app');
const pool = require('./config/db');
const { ORDER_EXPIRY_MINUTES } = require('./config/orders');
const { startExpiryJob } = require('./jobs/expire-orders');

const PORT = process.env.PORT || 3000;

const server = app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);

  // Which settings were found? Names only, never the values.
  const found = (name) => (process.env[name] ? 'yes' : 'NO');
  console.log(
    `Settings found: DATABASE_URL=${found('DATABASE_URL')}, JWT_SECRET=${found('JWT_SECRET')}, ` +
      `PAYSTACK_SECRET_KEY=${found('PAYSTACK_SECRET_KEY')}, ` +
      `PAYSTACK_CALLBACK_URL=${found('PAYSTACK_CALLBACK_URL')}, TRUST_PROXY=${found('TRUST_PROXY')}`
  );

  // Does the database answer? Only the error code is printed, never the address.
  pool
    .query('SELECT 1')
    .then(() => console.log('Database connection: OK'))
    .catch((error) =>
      console.error('Database connection FAILED:', error.code || error.message || error)
    );
});

// Unpaid orders are cancelled after a while and their items go back on the shelf.
const stopExpiryJob = startExpiryJob();
console.log(`Unpaid orders expire after ${ORDER_EXPIRY_MINUTES} minutes.`);

// When the host (or you, with Ctrl + C) asks the server to stop, finish politely:
// stop the job, stop taking new requests, close the database connections.
function shutDown(signal) {
  console.log(`${signal} received. Shutting down...`);
  stopExpiryJob();

  server.close(() => {
    pool.end().finally(() => process.exit(0));
  });

  // If something refuses to finish, leave anyway after 10 seconds
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutDown('SIGTERM'));
process.on('SIGINT', () => shutDown('SIGINT'));