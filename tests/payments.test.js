const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  app,
  pool,
  request,
  resetDatabase,
  createUser,
  loginAs,
  authHeader,
  closeDatabase,
} = require('./helpers');
const { settlePayment } = require('../src/services/payments');

// NOTHING in this file talks to Paystack. We pretend to be Paystack by passing
// made-up answers to our own settlement code.
describe('payments', () => {
  let sam;
  let samToken;
  let kimToken;

  beforeEach(async () => {
    await resetDatabase();
    sam = await createUser({ email: 'sam@example.com' });
    samToken = await loginAs(sam);
    kimToken = await loginAs(await createUser({ email: 'kim@example.com' }));
  });

  after(closeDatabase);

  // An order and a payment attempt for it, straight in the database
  async function makeOrderWithPayment({ status = 'pending', total = 59997 } = {}) {
    const order = await pool.query(
      'INSERT INTO orders (user_id, status, total_cents) VALUES ($1, $2, $3) RETURNING id',
      [sam.id, status, total]
    );
    const orderId = order.rows[0].id;
    const reference = `order-${orderId}-test`;
    await pool.query(
      'INSERT INTO payments (order_id, reference, amount_cents) VALUES ($1, $2, $3)',
      [orderId, reference, total]
    );
    return { orderId, reference, total };
  }

  async function statusesOf({ orderId, reference }) {
    const order = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    const payment = await pool.query('SELECT status FROM payments WHERE reference = $1', [reference]);
    return { order: order.rows[0].status, payment: payment.rows[0].status };
  }

  describe('settling a payment (the one place that marks orders paid)', () => {
    it('marks the order paid when Paystack confirms the right amount', async () => {
      const made = await makeOrderWithPayment();
      const result = await settlePayment(made.reference, { status: 'success', amount: made.total });

      assert.equal(result.outcome, 'paid');
      assert.deepEqual(await statusesOf(made), { order: 'paid', payment: 'success' });
    });

    it('is idempotent: the same confirmation twice changes nothing the second time', async () => {
      const made = await makeOrderWithPayment();
      await settlePayment(made.reference, { status: 'success', amount: made.total });
      const second = await settlePayment(made.reference, { status: 'success', amount: made.total });

      assert.equal(second.outcome, 'already_processed');
      assert.deepEqual(await statusesOf(made), { order: 'paid', payment: 'success' });
    });

    it('two confirmations arriving at the same moment still pay the order only once', async () => {
      const made = await makeOrderWithPayment();
      const tx = { status: 'success', amount: made.total };

      const results = await Promise.all([
        settlePayment(made.reference, tx),
        settlePayment(made.reference, tx),
      ]);

      assert.deepEqual(results.map((r) => r.outcome).sort(), ['already_processed', 'paid']);
      assert.deepEqual(await statusesOf(made), { order: 'paid', payment: 'success' });
    });

    it('does NOT mark the order paid when the amount is wrong', async () => {
      const made = await makeOrderWithPayment();
      const result = await settlePayment(made.reference, { status: 'success', amount: 100 });

      assert.equal(result.outcome, 'amount_mismatch');
      assert.deepEqual(await statusesOf(made), { order: 'pending', payment: 'needs_refund' });
    });

    it('flags money that arrives for a cancelled order, and leaves the order cancelled', async () => {
      const made = await makeOrderWithPayment({ status: 'cancelled' });
      const result = await settlePayment(made.reference, { status: 'success', amount: made.total });

      assert.equal(result.outcome, 'order_not_pending');
      assert.deepEqual(await statusesOf(made), { order: 'cancelled', payment: 'needs_refund' });
    });

    it('a failed payment leaves the order pending, and a later success still works', async () => {
      const made = await makeOrderWithPayment();

      const failed = await settlePayment(made.reference, { status: 'failed', amount: made.total });
      assert.equal(failed.outcome, 'failed');
      assert.deepEqual(await statusesOf(made), { order: 'pending', payment: 'failed' });

      const retry = await settlePayment(made.reference, { status: 'success', amount: made.total });
      assert.equal(retry.outcome, 'paid');
    });

    it('changes nothing while the customer has not finished paying', async () => {
      const made = await makeOrderWithPayment();
      const result = await settlePayment(made.reference, { status: 'abandoned', amount: made.total });

      assert.equal(result.outcome, 'not_completed');
      assert.deepEqual(await statusesOf(made), { order: 'pending', payment: 'initiated' });
    });

    it('knows when a reference is not ours', async () => {
      const result = await settlePayment('order-999-nope', { status: 'success', amount: 1 });
      assert.equal(result.outcome, 'unknown_reference');
    });
  });

  describe('the webhook door', () => {
    const sign = (body) =>
      crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(body).digest('hex');

    const send = (body, signature) => {
      const req = request(app).post('/webhooks/paystack').set('Content-Type', 'application/json');
      if (signature !== undefined) req.set('x-paystack-signature', signature);
      return req.send(body);
    };

    it('rejects a missing or wrong signature (401)', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'x' } });

      assert.equal((await send(body)).status, 401);
      assert.equal((await send(body, 'not-the-right-signature')).status, 401);
      assert.equal((await send(body, sign('a different body'))).status, 401);
    });

    it('accepts a correctly signed message but ignores references that are not ours', async () => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'order-1-unknown' } });
      const res = await send(body, sign(body));

      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { received: true });
    });

    it('ignores other event types without changing anything', async () => {
      const made = await makeOrderWithPayment();
      const body = JSON.stringify({ event: 'charge.failed', data: { reference: made.reference } });
      const res = await send(body, sign(body));

      assert.equal(res.status, 200);
      assert.deepEqual(await statusesOf(made), { order: 'pending', payment: 'initiated' });
    });
  });

  describe('the payment doors (checks that happen before Paystack is contacted)', () => {
    it('need a login', async () => {
      assert.equal((await request(app).post('/orders/1/pay')).status, 401);
      assert.equal((await request(app).get('/payments/verify/order-1-x')).status, 401);
    });

    it('will not start a payment for somebody else\'s order', async () => {
      const made = await makeOrderWithPayment(); // belongs to sam
      const res = await request(app).post(`/orders/${made.orderId}/pay`).set(authHeader(kimToken));
      assert.equal(res.status, 404);
    });

    it('will not start a payment for an order that is not pending', async () => {
      const made = await makeOrderWithPayment({ status: 'cancelled' });
      const res = await request(app).post(`/orders/${made.orderId}/pay`).set(authHeader(samToken));
      assert.equal(res.status, 409);
      assert.match(res.body.message, /cancelled/);
    });

    it('verify: unknown or somebody else\'s reference is a 404, a malformed one is a 400', async () => {
      const made = await makeOrderWithPayment(); // belongs to sam

      const unknown = await request(app).get('/payments/verify/order-999-nope').set(authHeader(samToken));
      assert.equal(unknown.status, 404);

      const notMine = await request(app).get(`/payments/verify/${made.reference}`).set(authHeader(kimToken));
      assert.equal(notMine.status, 404);

      const malformed = await request(app).get('/payments/verify/bad!!ref').set(authHeader(samToken));
      assert.equal(malformed.status, 400);
    });
  });
});