const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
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
const { idempotent } = require('../src/middleware/idempotency');
const { deleteOldKeys } = require('../src/services/idempotency');

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('idempotency keys', () => {
  let sam;
  let kim;
  let samToken;
  let kimToken;
  let product;

  beforeEach(async () => {
    await resetDatabase();
    sam = await createUser({ email: 'sam@example.com' });
    kim = await createUser({ email: 'kim@example.com' });
    samToken = await loginAs(sam);
    kimToken = await loginAs(kim);
    product = await createProduct({ name: 'Mouse', price_cents: 24999, stock: 10 });
  });

  after(closeDatabase);

  const addToCart = (token, quantity) =>
    request(app)
      .post('/cart/items')
      .set(authHeader(token))
      .send({ product_id: product.id, quantity });

  const checkout = (token, key, body) => {
    const call = request(app).post('/checkout').set(authHeader(token)).set('Idempotency-Key', key);
    return body === undefined ? call : call.send(body);
  };

  const countOf = async (table) =>
    (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;

  describe('on checkout', () => {
    it('the same key twice creates ONE order and replays the answer', async () => {
      await addToCart(samToken, 2);

      const first = await checkout(samToken, 'key-checkout-0001');
      const second = await checkout(samToken, 'key-checkout-0001');

      assert.equal(first.status, 201);
      assert.equal(second.status, 201);
      assert.deepEqual(second.body, first.body); // exactly the same answer, the same order id
      assert.equal(first.headers['idempotent-replayed'], undefined);
      assert.equal(second.headers['idempotent-replayed'], 'true');

      assert.equal(await countOf('orders'), 1);
      const stock = await pool.query('SELECT stock FROM products WHERE id = $1', [product.id]);
      assert.equal(stock.rows[0].stock, 8); // taken once, not twice
    });

    it('a different key is a different request', async () => {
      await addToCart(samToken, 2);

      assert.equal((await checkout(samToken, 'key-checkout-0002')).status, 201);

      // The cart is empty now, so a genuinely new request has nothing to buy
      assert.equal((await checkout(samToken, 'key-checkout-0003')).status, 400);
    });

    it('the same key with a different request is refused (422)', async () => {
      await addToCart(samToken, 2);

      assert.equal((await checkout(samToken, 'key-checkout-0004', {})).status, 201);

      const clash = await checkout(samToken, 'key-checkout-0004', { something: 'else' });
      assert.equal(clash.status, 422);
      assert.equal(await countOf('orders'), 1);
    });

    it('refuses a badly formed key (400)', async () => {
      assert.equal((await checkout(samToken, 'short')).status, 400);
      assert.equal((await checkout(samToken, 'has spaces and !!!')).status, 400);
    });

    it('without a key everything works as before', async () => {
      await addToCart(samToken, 2);

      const first = await request(app).post('/checkout').set(authHeader(samToken));
      const second = await request(app).post('/checkout').set(authHeader(samToken));

      assert.equal(first.status, 201);
      assert.equal(second.status, 400); // nothing left in the cart
      assert.equal(await countOf('idempotency_keys'), 0);
    });

    it('keys belong to one account: another customer cannot see or reuse an answer', async () => {
      await addToCart(samToken, 2);
      assert.equal((await checkout(samToken, 'key-shared-0001')).status, 201);

      // Kim uses the very same key. It is HER request, so it runs (and her cart is empty).
      const kims = await checkout(kimToken, 'key-shared-0001');
      assert.equal(kims.status, 400);
      assert.equal(kims.headers['idempotent-replayed'], undefined);
    });

    it('the browser may send the header (CORS preflight)', async () => {
      const res = await request(app)
        .options('/checkout')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key');

      assert.equal(res.status, 204);
      assert.match(res.headers['access-control-allow-headers'], /idempotency-key/i);
    });
  });

  describe('the middleware on its own', () => {
    // A tiny app with doors that count how many times their work really ran
    function miniApp() {
      const calls = { work: 0, slow: 0, flaky: 0, conflict: 0 };
      const mini = express();
      mini.use(express.json());

      // A stand-in for "authenticate": the test says who is asking
      mini.use((req, res, next) => {
        req.user = { id: Number(req.get('x-test-user')) };
        next();
      });

      mini.post('/work', idempotent, (req, res) => {
        calls.work += 1;
        res.status(201).json({ call: calls.work });
      });

      mini.post('/slow', idempotent, async (req, res) => {
        calls.slow += 1;
        const call = calls.slow;
        await sleep(300);
        res.status(201).json({ call });
      });

      mini.post('/flaky', idempotent, (req, res) => {
        calls.flaky += 1;
        if (calls.flaky === 1) return res.status(500).json({ message: 'something broke' });
        return res.status(201).json({ call: calls.flaky });
      });

      mini.post('/conflict', idempotent, (req, res) => {
        calls.conflict += 1;
        res.status(409).json({ message: 'no', call: calls.conflict });
      });

      return { mini, calls };
    }

    const post = (mini, path, key, user = sam) => {
      const call = request(mini).post(path).set('x-test-user', String(user.id));
      return (key ? call.set('Idempotency-Key', key) : call).send({});
    };

    it('runs the work once and replays the answer', async () => {
      const { mini, calls } = miniApp();

      const first = await post(mini, '/work', 'key-work-000001');
      const second = await post(mini, '/work', 'key-work-000001');

      assert.equal(calls.work, 1);
      assert.deepEqual(second.body, { call: 1 });
      assert.equal(second.headers['idempotent-replayed'], 'true');
      assert.equal(first.status, second.status);
    });

    it('also replays mistakes (4xx), because the same request would fail the same way', async () => {
      const { mini, calls } = miniApp();

      const first = await post(mini, '/conflict', 'key-conflict-001');
      const second = await post(mini, '/conflict', 'key-conflict-001');

      assert.equal(first.status, 409);
      assert.equal(second.status, 409);
      assert.equal(calls.conflict, 1);
      assert.equal(second.headers['idempotent-replayed'], 'true');
    });

    it('does NOT save server errors (5xx), so a retry runs the work again', async () => {
      const { mini, calls } = miniApp();

      const first = await post(mini, '/flaky', 'key-flaky-000001');
      assert.equal(first.status, 500);

      const left = await pool.query(
        "SELECT COUNT(*)::int AS n FROM idempotency_keys WHERE idempotency_key = 'key-flaky-000001'"
      );
      assert.equal(left.rows[0].n, 0);

      const second = await post(mini, '/flaky', 'key-flaky-000001');
      assert.equal(second.status, 201);
      assert.equal(calls.flaky, 2);
      assert.equal(second.headers['idempotent-replayed'], undefined);
    });

    it('two requests at the same moment run the work only once', async () => {
      const { mini, calls } = miniApp();

      const [a, b] = await Promise.all([
        post(mini, '/slow', 'key-slow-0000001'),
        post(mini, '/slow', 'key-slow-0000001'),
      ]);

      assert.equal(calls.slow, 1);
      assert.equal(a.status, 201);
      assert.equal(b.status, 201);
      assert.deepEqual(a.body, b.body); // the second one waited and got the same answer
    });

    it('treats the same key from different accounts as different requests', async () => {
      const { mini, calls } = miniApp();

      const first = await post(mini, '/work', 'key-people-00001', sam);
      const second = await post(mini, '/work', 'key-people-00001', kim);

      assert.equal(calls.work, 2);
      assert.deepEqual([first.body.call, second.body.call], [1, 2]);
    });

    it('without a key it simply runs every time', async () => {
      const { mini, calls } = miniApp();

      await post(mini, '/work', null);
      await post(mini, '/work', null);

      assert.equal(calls.work, 2);
    });

    it('takes over an abandoned unfinished request (the server was probably stopped)', async () => {
      const { mini, calls } = miniApp();

      await pool.query(
        `INSERT INTO idempotency_keys
           (user_id, idempotency_key, method, path, request_hash, status, created_at)
         VALUES ($1, 'key-stuck-000001', 'POST', '/work', 'x', 'in_progress', NOW() - interval '5 minutes')`,
        [sam.id]
      );

      const res = await post(mini, '/work', 'key-stuck-000001');

      assert.equal(res.status, 201);
      assert.equal(calls.work, 1);
    });
  });

  describe('cleaning up', () => {
    it('forgets keys older than 24 hours and keeps recent ones', async () => {
      await pool.query(
        `INSERT INTO idempotency_keys
           (user_id, idempotency_key, method, path, request_hash, status, created_at)
         VALUES
           ($1, 'key-old-00000001', 'POST', '/checkout', 'x', 'completed', NOW() - interval '25 hours'),
           ($1, 'key-new-00000001', 'POST', '/checkout', 'x', 'completed', NOW() - interval '1 hour')`,
        [sam.id]
      );

      assert.equal(await deleteOldKeys(), 1);

      const left = await pool.query('SELECT idempotency_key FROM idempotency_keys');
      assert.deepEqual(
        left.rows.map((row) => row.idempotency_key),
        ['key-new-00000001']
      );
    });
  });
});