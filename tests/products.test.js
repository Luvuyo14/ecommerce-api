const { describe, it, before, after } = require('node:test');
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

describe('products', () => {
  let adminToken;
  let customerToken;
  let mouse;
  let hidden;

  before(async () => {
    await resetDatabase();
    const admin = await createUser({ email: 'admin@example.com', role: 'admin' });
    const customer = await createUser({ email: 'sam@example.com' });
    adminToken = await loginAs(admin);
    customerToken = await loginAs(customer);

    mouse = await createProduct({
      name: 'Wireless Mouse',
      description: 'USB receiver included',
      price_cents: 24999,
      stock: 40,
    });
    await createProduct({ name: 'Keyboard', price_cents: 79999, stock: 15 });
    hidden = await createProduct({ name: 'Old Speaker', is_active: false });
    await createProduct({ name: '100% Cotton Shirt', price_cents: 19999, stock: 5 });
  });

  after(closeDatabase);

  describe('public browsing', () => {
    it('lists only active products', async () => {
      const res = await request(app).get('/products');
      assert.equal(res.status, 200);
      assert.equal(res.body.pagination.total, 3);
      const names = res.body.data.map((product) => product.name);
      assert.ok(!names.includes('Old Speaker'));
    });

    it('searches names and descriptions, ignoring capital letters', async () => {
      const byName = await request(app).get('/products?search=KEYBOARD');
      assert.equal(byName.body.pagination.total, 1);

      const byDescription = await request(app).get('/products?search=usb');
      assert.equal(byDescription.body.data[0].name, 'Wireless Mouse');
    });

    it('treats % and _ in a search as plain text, not wildcards', async () => {
      const percent = await request(app).get('/products?search=%25'); // %25 is "%"
      assert.equal(percent.body.pagination.total, 1);
      assert.equal(percent.body.data[0].name, '100% Cotton Shirt');

      const underscore = await request(app).get('/products?search=_');
      assert.equal(underscore.body.pagination.total, 0);
    });

    it('paginates and caps the page size at 50', async () => {
      const page2 = await request(app).get('/products?limit=1&page=2');
      assert.equal(page2.body.data.length, 1);
      assert.equal(page2.body.pagination.page, 2);
      assert.equal(page2.body.pagination.totalPages, 3);

      const huge = await request(app).get('/products?limit=1000');
      assert.equal(huge.body.pagination.limit, 50);
    });

    it('shows one product, hides inactive ones, and validates the id', async () => {
      const found = await request(app).get(`/products/${mouse.id}`);
      assert.equal(found.status, 200);
      assert.equal(found.body.data.price_cents, 24999);

      assert.equal((await request(app).get(`/products/${hidden.id}`)).status, 404);
      assert.equal((await request(app).get('/products/99999')).status, 404);
      assert.equal((await request(app).get('/products/abc')).status, 400);
    });
  });

  describe('admin management', () => {
    it('customers cannot create products (403)', async () => {
      const res = await request(app)
        .post('/admin/products')
        .set(authHeader(customerToken))
        .send({ name: 'Sneaky', price_cents: 1 });
      assert.equal(res.status, 403);
    });

    it('rejects invalid products (400)', async () => {
      const bad = [
        { name: 'Bad', price_cents: -5 },
        { name: 'Bad', price_cents: 99.5 },
        { name: 'Bad', price_cents: '100' },
        { price_cents: 100 },
        { name: 'Bad', price_cents: 100, stock: -1 },
      ];
      for (const body of bad) {
        const res = await request(app)
          .post('/admin/products')
          .set(authHeader(adminToken))
          .send(body);
        assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      }
    });

    it('creates, changes, and refuses to change stock through the normal update', async () => {
      const created = await request(app)
        .post('/admin/products')
        .set(authHeader(adminToken))
        .send({ name: 'Gaming Mouse Pad', price_cents: 14999, stock: 30 });
      assert.equal(created.status, 201);
      const id = created.body.data.id;

      const changed = await request(app)
        .patch(`/admin/products/${id}`)
        .set(authHeader(adminToken))
        .send({ price_cents: 12999 });
      assert.equal(changed.status, 200);
      assert.equal(changed.body.data.price_cents, 12999);

      const withStock = await request(app)
        .patch(`/admin/products/${id}`)
        .set(authHeader(adminToken))
        .send({ stock: 5 });
      assert.equal(withStock.status, 400);

      const empty = await request(app)
        .patch(`/admin/products/${id}`)
        .set(authHeader(adminToken))
        .send({});
      assert.equal(empty.status, 400);

      const missing = await request(app)
        .patch('/admin/products/99999')
        .set(authHeader(adminToken))
        .send({ name: 'Ghost' });
      assert.equal(missing.status, 404);
    });

    it('sets and adjusts stock, and never lets it go below zero', async () => {
      const set = await request(app)
        .patch(`/admin/products/${mouse.id}/stock`)
        .set(authHeader(adminToken))
        .send({ stock: 50 });
      assert.equal(set.body.data.stock, 50);

      const less = await request(app)
        .patch(`/admin/products/${mouse.id}/stock`)
        .set(authHeader(adminToken))
        .send({ change: -20 });
      assert.equal(less.body.data.stock, 30);

      const tooMuch = await request(app)
        .patch(`/admin/products/${mouse.id}/stock`)
        .set(authHeader(adminToken))
        .send({ change: -100 });
      assert.equal(tooMuch.status, 409);

      const row = await pool.query('SELECT stock FROM products WHERE id = $1', [mouse.id]);
      assert.equal(row.rows[0].stock, 30); // unchanged by the refused request

      const both = await request(app)
        .patch(`/admin/products/${mouse.id}/stock`)
        .set(authHeader(adminToken))
        .send({ stock: 1, change: 1 });
      assert.equal(both.status, 400);
    });

    it('delete only hides a product: customers lose it, admins keep it', async () => {
      const deleted = await request(app)
        .delete(`/admin/products/${mouse.id}`)
        .set(authHeader(adminToken));
      assert.equal(deleted.status, 200);
      assert.equal(deleted.body.data.is_active, false);

      assert.equal((await request(app).get(`/products/${mouse.id}`)).status, 404);

      const adminList = await request(app)
        .get('/admin/products?limit=50')
        .set(authHeader(adminToken));
      const row = adminList.body.data.find((product) => product.id === mouse.id);
      assert.equal(row.is_active, false);
    });
  });
});