const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  app,
  pool,
  request,
  resetDatabase,
  createUser,
  loginAs,
  authHeader,
  createProduct,
  closeDatabase,
} = require('./helpers');
const { expireStaleOrders } = require('../src/services/expiry');
const { startExpiryJob } = require('../src/Jobs/expire-orders');
const { settlePayment } = require('../src/services/payments');
const { ORDER_EXPIRY_MINUTES, PAYMENT_GRACE_MINUTES } = require('../src/config/orders');

describe('expiring unpaid orders', () => {
  let samToken;
  let kimToken;
  let product;

  beforeEach(async () => {
    await resetDatabase();
    samToken = await loginAs(await createUser({ email: 'sam@example.com' }));
    kimToken = await loginAs(await createUser({ email: 'kim@example.com' }));
    product = await createProduct({ name: 'Mouse', price_cents: 24999, stock: 10 });
  });

  after(closeDatabase);

  // ---------- small helpers ----------

  // Puts the quantity in the cart and checks out through the real doors. Gives back the order id.
  async function checkoutAs(token, quantity) {
    const added = await request(app)
      .post('/cart/items')
      .set(authHeader(token))
      .send({ product_id: product.id, quantity });
    assert.equal(added.status, 200);

    const response = await request(app).post('/checkout').set(authHeader(token));
    assert.equal(response.status, 201);
    return response.body.data.id;
  }

  // Makes an order look as if it was created this many minutes ago
  const age = (orderId, minutes) =>
    pool.query(
      'UPDATE orders SET created_at = NOW() - make_interval(mins => $1::int) WHERE id = $2',
      [minutes, orderId]
    );

  const stockNow = async () =>
    (await pool.query('SELECT stock FROM products WHERE id = $1', [product.id])).rows[0].stock;

  const orderRow = async (orderId) =>
    (await pool.query('SELECT status, cancel_reason, total_cents FROM orders WHERE id = $1', [orderId]))
      .rows[0];

  // A payment attempt that was started this many minutes ago
  async function addPayment(orderId, minutesAgo, status = 'initiated') {
    const { total_cents: total } = await orderRow(orderId);
    const reference = `order-${orderId}-test${minutesAgo}`;
    await pool.query(
      `INSERT INTO payments (order_id, reference, amount_cents, status, created_at)
       VALUES ($1, $2, $3, $4, NOW() - make_interval(mins => $5::int))`,
      [orderId, reference, total, status, minutesAgo]
    );
    return { reference, total };
  }

  async function waitFor(check, milliseconds = 3000) {
    const end = Date.now() + milliseconds;
    while (Date.now() < end) {
      if (await check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  }

  // ---------- the rules ----------

  it('cancels an old unpaid order, returns its stock, and does it only once', async () => {
    const orderId = await checkoutAs(samToken, 3);
    assert.equal(await stockNow(), 7);

    await age(orderId, ORDER_EXPIRY_MINUTES + 1);

    assert.equal(await expireStaleOrders(), 1);
    assert.deepEqual(
      { status: (await orderRow(orderId)).status, reason: (await orderRow(orderId)).cancel_reason },
      { status: 'cancelled', reason: 'expired' }
    );
    assert.equal(await stockNow(), 10);

    // A second sweep must not return the same stock again
    assert.equal(await expireStaleOrders(), 0);
    assert.equal(await stockNow(), 10);
  });

  it('leaves a young order alone', async () => {
    const orderId = await checkoutAs(samToken, 3);
    await age(orderId, ORDER_EXPIRY_MINUTES - 1);

    assert.equal(await expireStaleOrders(), 0);
    assert.equal((await orderRow(orderId)).status, 'pending');
    assert.equal(await stockNow(), 7);
  });

  it('never touches paid or already cancelled orders, however old', async () => {
    const paidId = await checkoutAs(samToken, 2);
    const cancelledId = await checkoutAs(kimToken, 2);

    await pool.query("UPDATE orders SET status = 'paid' WHERE id = $1", [paidId]);
    await pool.query("UPDATE orders SET status = 'cancelled', cancel_reason = 'customer' WHERE id = $1", [
      cancelledId,
    ]);
    await age(paidId, ORDER_EXPIRY_MINUTES + 100);
    await age(cancelledId, ORDER_EXPIRY_MINUTES + 100);

    assert.equal(await expireStaleOrders(), 0);
    assert.equal((await orderRow(paidId)).status, 'paid');
    assert.equal((await orderRow(cancelledId)).cancel_reason, 'customer');
  });

  it('leaves an order alone while a payment was started recently, and expires it after the grace time', async () => {
    const orderId = await checkoutAs(samToken, 3);
    await age(orderId, ORDER_EXPIRY_MINUTES + 10);

    // The customer started paying one minute ago: they may be on Paystack's page right now
    await addPayment(orderId, 1);
    assert.equal(await expireStaleOrders(), 0);
    assert.equal((await orderRow(orderId)).status, 'pending');

    // The same attempt, but long ago: nobody is paying any more
    await pool.query(
      "UPDATE payments SET created_at = NOW() - make_interval(mins => $1::int) WHERE order_id = $2",
      [PAYMENT_GRACE_MINUTES + 1, orderId]
    );
    assert.equal(await expireStaleOrders(), 1);
    assert.equal((await orderRow(orderId)).status, 'cancelled');
  });

  it('two sweeps at the same moment return the stock only once', async () => {
    const orderId = await checkoutAs(samToken, 4);
    await age(orderId, ORDER_EXPIRY_MINUTES + 1);

    const [first, second] = await Promise.all([expireStaleOrders(), expireStaleOrders()]);

    assert.equal(first + second, 1);
    assert.equal(await stockNow(), 10);
  });

  it('checkout returns the stock of expired orders by itself, without the background job', async () => {
    // Kim puts all 10 in her cart while they are still on the shelf
    const kimAdded = await request(app)
      .post('/cart/items')
      .set(authHeader(kimToken))
      .send({ product_id: product.id, quantity: 10 });
    assert.equal(kimAdded.status, 200);

    // Sam checks out all 10 and never pays
    const samsOrder = await checkoutAs(samToken, 10);
    assert.equal(await stockNow(), 0);
    await age(samsOrder, ORDER_EXPIRY_MINUTES + 1);

    // Kim's checkout sweeps first, so the stock Sam was holding is free again
    const kimCheckout = await request(app).post('/checkout').set(authHeader(kimToken));
    assert.equal(kimCheckout.status, 201);
    assert.equal((await orderRow(samsOrder)).cancel_reason, 'expired');
  });

  it('a payment that arrives after the order expired is flagged for a refund, not lost', async () => {
    const orderId = await checkoutAs(samToken, 3);
    await age(orderId, ORDER_EXPIRY_MINUTES + 10);
    const { reference, total } = await addPayment(orderId, PAYMENT_GRACE_MINUTES + 5);

    assert.equal(await expireStaleOrders(), 1);

    // Paystack now says the old payment succeeded
    const result = await settlePayment(reference, { status: 'success', amount: total });

    assert.equal(result.outcome, 'order_not_pending');
    assert.equal(result.paymentStatus, 'needs_refund');
    assert.equal((await orderRow(orderId)).status, 'cancelled'); // the order stays cancelled
  });

  // ---------- what the API shows ----------

  it('shows when an order expires and why it was cancelled', async () => {
    const orderId = await checkoutAs(samToken, 2);

    const pending = await request(app).get(`/orders/${orderId}`).set(authHeader(samToken));
    assert.equal(pending.body.data.cancel_reason, null);

    const created = new Date(pending.body.data.created_at).getTime();
    const expires = new Date(pending.body.data.expires_at).getTime();
    assert.ok(Math.abs(expires - created - ORDER_EXPIRY_MINUTES * 60 * 1000) < 1000);

    await age(orderId, ORDER_EXPIRY_MINUTES + 1);
    await expireStaleOrders();

    const expired = await request(app).get(`/orders/${orderId}`).set(authHeader(samToken));
    assert.equal(expired.body.data.status, 'cancelled');
    assert.equal(expired.body.data.cancel_reason, 'expired');
    assert.equal(expired.body.data.expires_at, null);
  });

  it('records "customer" when the customer cancels', async () => {
    const orderId = await checkoutAs(samToken, 2);

    const cancel = await request(app).post(`/orders/${orderId}/cancel`).set(authHeader(samToken));

    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.data.cancel_reason, 'customer');
  });

  // ---------- the background job ----------

  it('the background job sweeps as soon as it starts', async () => {
    const orderId = await checkoutAs(samToken, 3);
    await age(orderId, ORDER_EXPIRY_MINUTES + 1);

    const stop = startExpiryJob();
    try {
      const done = await waitFor(async () => (await orderRow(orderId)).status === 'cancelled');
      assert.ok(done, 'the job did not cancel the old order in time');
      assert.equal(await stockNow(), 10);
    } finally {
      stop();
    }
  });
});