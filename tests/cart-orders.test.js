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

describe('cart, checkout and orders', () => {
  let samToken;
  let kimToken;
  let mouse;
  let cable;
  let webcam;
  let hidden;
  let headphones;

  // Every test starts from a fresh, known database
  beforeEach(async () => {
    await resetDatabase();
    samToken = await loginAs(await createUser({ email: 'sam@example.com' }));
    kimToken = await loginAs(await createUser({ email: 'kim@example.com' }));

    mouse = await createProduct({ name: 'Mouse', price_cents: 24999, stock: 40 });
    cable = await createProduct({ name: 'Cable', price_cents: 9999, stock: 120 });
    webcam = await createProduct({ name: 'Webcam', price_cents: 54999, stock: 0 });
    hidden = await createProduct({ name: 'Old Speaker', is_active: false, stock: 3 });
    headphones = await createProduct({ name: 'Headphones', price_cents: 149999, stock: 8 });
  });

  after(closeDatabase);

  const addToCart = (token, product, quantity) =>
    request(app)
      .post('/cart/items')
      .set(authHeader(token))
      .send({ product_id: product.id, quantity });

  const stockOf = async (product) => {
    const result = await pool.query('SELECT stock FROM products WHERE id = $1', [product.id]);
    return result.rows[0].stock;
  };

  describe('cart', () => {
    it('needs a login', async () => {
      assert.equal((await request(app).get('/cart')).status, 401);
    });

    it('starts empty', async () => {
      const res = await request(app).get('/cart').set(authHeader(samToken));
      assert.deepEqual(res.body.data.items, []);
      assert.equal(res.body.data.total_cents, 0);
    });

    it('adding the same product twice merges the lines', async () => {
      await addToCart(samToken, mouse, 2);
      const res = await addToCart(samToken, mouse, 1);

      assert.equal(res.body.data.items.length, 1);
      assert.equal(res.body.data.items[0].quantity, 3);
      assert.equal(res.body.data.total_cents, 74997);
    });

    it('refuses bad additions', async () => {
      assert.equal((await addToCart(samToken, webcam, 1)).status, 409); // out of stock
      assert.equal((await addToCart(samToken, hidden, 1)).status, 404); // hidden
      assert.equal((await addToCart(samToken, mouse, 0)).status, 400);
      assert.equal((await addToCart(samToken, mouse, 2.5)).status, 400);

      const tooMany = await addToCart(samToken, headphones, 9); // only 8 in stock
      assert.equal(tooMany.status, 409);
      assert.match(tooMany.body.message, /Only 8/);
    });

    it('keeps every customer\'s cart private', async () => {
      await addToCart(samToken, mouse, 1);

      const kimsCart = await request(app).get('/cart').set(authHeader(kimToken));
      assert.deepEqual(kimsCart.body.data.items, []);

      const kimTriesToDelete = await request(app)
        .delete(`/cart/items/${mouse.id}`)
        .set(authHeader(kimToken));
      assert.equal(kimTriesToDelete.status, 404);

      const samsCart = await request(app).get('/cart').set(authHeader(samToken));
      assert.equal(samsCart.body.data.items.length, 1);
    });
  });

  describe('checkout', () => {
    it('turns the cart into a pending order, takes stock, and empties the cart', async () => {
      await addToCart(samToken, mouse, 2);
      await addToCart(samToken, cable, 1);

      const res = await request(app).post('/checkout').set(authHeader(samToken));
      assert.equal(res.status, 201);
      assert.equal(res.body.data.status, 'pending');
      assert.equal(res.body.data.total_cents, 59997);
      assert.equal(res.body.data.items.length, 2);

      assert.equal(await stockOf(mouse), 38);
      assert.equal(await stockOf(cable), 119);

      const cart = await request(app).get('/cart').set(authHeader(samToken));
      assert.deepEqual(cart.body.data.items, []);
    });

    it('freezes prices: a later price change does not rewrite the order', async () => {
      await addToCart(samToken, mouse, 2);
      const checkout = await request(app).post('/checkout').set(authHeader(samToken));
      const orderId = checkout.body.data.id;

      await pool.query('UPDATE products SET price_cents = 29999 WHERE id = $1', [mouse.id]);

      const order = await request(app).get(`/orders/${orderId}`).set(authHeader(samToken));
      assert.equal(order.body.data.items[0].unit_price_cents, 24999);
      assert.equal(order.body.data.total_cents, 49998);
    });

    it('refuses an empty cart (400)', async () => {
      const res = await request(app).post('/checkout').set(authHeader(samToken));
      assert.equal(res.status, 400);
    });

    it('is all-or-nothing: a stock problem changes nothing', async () => {
      await addToCart(samToken, headphones, 5);
      await pool.query('UPDATE products SET stock = 3 WHERE id = $1', [headphones.id]);

      const res = await request(app).post('/checkout').set(authHeader(samToken));
      assert.equal(res.status, 409);
      assert.equal(res.body.problems.length, 1);

      assert.equal(await stockOf(headphones), 3); // untouched
      const cart = await request(app).get('/cart').set(authHeader(samToken));
      assert.equal(cart.body.data.items.length, 1); // cart still there
      const orders = await pool.query('SELECT COUNT(*)::int AS n FROM orders');
      assert.equal(orders.rows[0].n, 0); // no half-made order
    });

    it('never sells the last items twice, even when two people press the button together', async () => {
      await addToCart(samToken, headphones, 8); // all 8 in stock
      await addToCart(kimToken, headphones, 8); // the same 8

      const [a, b] = await Promise.all([
        request(app).post('/checkout').set(authHeader(samToken)),
        request(app).post('/checkout').set(authHeader(kimToken)),
      ]);

      assert.deepEqual([a.status, b.status].sort(), [201, 409]);
      assert.equal(await stockOf(headphones), 0); // never negative
      const orders = await pool.query('SELECT COUNT(*)::int AS n FROM orders');
      assert.equal(orders.rows[0].n, 1);
    });
  });

  describe('orders', () => {
    it('hides one customer\'s orders from everyone else', async () => {
      await addToCart(samToken, mouse, 1);
      const checkout = await request(app).post('/checkout').set(authHeader(samToken));
      const orderId = checkout.body.data.id;

      const kimLooks = await request(app).get(`/orders/${orderId}`).set(authHeader(kimToken));
      assert.equal(kimLooks.status, 404);

      const kimCancels = await request(app)
        .post(`/orders/${orderId}/cancel`)
        .set(authHeader(kimToken));
      assert.equal(kimCancels.status, 404);

      const kimsList = await request(app).get('/orders').set(authHeader(kimToken));
      assert.equal(kimsList.body.pagination.total, 0);

      const samsList = await request(app).get('/orders').set(authHeader(samToken));
      assert.equal(samsList.body.pagination.total, 1);
    });

    it('cancelling a pending order puts the stock back, once', async () => {
      await addToCart(samToken, mouse, 2);
      const checkout = await request(app).post('/checkout').set(authHeader(samToken));
      const orderId = checkout.body.data.id;
      assert.equal(await stockOf(mouse), 38);

      const cancel = await request(app)
        .post(`/orders/${orderId}/cancel`)
        .set(authHeader(samToken));
      assert.equal(cancel.status, 200);
      assert.equal(cancel.body.data.status, 'cancelled');
      assert.equal(await stockOf(mouse), 40);

      const again = await request(app)
        .post(`/orders/${orderId}/cancel`)
        .set(authHeader(samToken));
      assert.equal(again.status, 409);
      assert.equal(await stockOf(mouse), 40); // not returned twice
    });

    it('validates order ids', async () => {
      assert.equal((await request(app).get('/orders/abc').set(authHeader(samToken))).status, 400);
      assert.equal((await request(app).get('/orders/99999').set(authHeader(samToken))).status, 404);
    });
  });
});