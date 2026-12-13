// How long an unpaid order may keep its items reserved, and how long a started payment is left alone.
// Both can be changed in .env (or in the hosting settings).

function minutesFrom(name, fallback, max) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
}

// Unpaid orders are cancelled after this many minutes (45 by default, 7 days at most).
const ORDER_EXPIRY_MINUTES = minutesFrom('ORDER_EXPIRY_MINUTES', 45, 10_080);

// An order with a payment started in the last few minutes is left alone, because the
// customer may be on Paystack's payment page right now (15 by default).
const PAYMENT_GRACE_MINUTES = minutesFrom('PAYMENT_GRACE_MINUTES', 15, 1_440);

module.exports = {
  ORDER_EXPIRY_MINUTES,
  ORDER_EXPIRY_MS: ORDER_EXPIRY_MINUTES * 60 * 1000,
  PAYMENT_GRACE_MINUTES,
};