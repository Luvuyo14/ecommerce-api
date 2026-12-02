const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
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

describe('authentication', () => {
  before(resetDatabase);
  after(closeDatabase);

  it('signup creates a customer and never returns or stores the plain password', async () => {
    const res = await request(app)
      .post('/auth/signup')
      .send({ email: 'Sam@Example.com', password: 'mypassword123' });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.email, 'sam@example.com'); // tidied to lowercase
    assert.equal(res.body.user.role, 'customer');
    assert.equal(res.body.user.password_hash, undefined);

    const row = await pool.query('SELECT password_hash FROM users WHERE email = $1', [
      'sam@example.com',
    ]);
    assert.notEqual(row.rows[0].password_hash, 'mypassword123');
  });

  it('rejects a second signup with the same email (409)', async () => {
    const res = await request(app)
      .post('/auth/signup')
      .send({ email: 'sam@example.com', password: 'anotherpassword' });
    assert.equal(res.status, 409);
  });

  it('ignores a role sent in the request, so nobody can make themselves admin', async () => {
    const res = await request(app)
      .post('/auth/signup')
      .send({ email: 'mallory@example.com', password: 'password123', role: 'admin' });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'customer');
  });

  it('rejects bad emails, short and too-long passwords, and empty bodies (400)', async () => {
    const bad = [
      { email: 'notanemail', password: 'password123' },
      { email: 'a@example.com', password: 'short' },
      { email: 'a@example.com', password: 'x'.repeat(73) },
      {},
    ];
    for (const body of bad) {
      const res = await request(app).post('/auth/signup').send(body);
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 60)}`);
    }
  });

  it('login returns a token for the right password', async () => {
    const user = await createUser({ email: 'kim@example.com' });
    const res = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: user.password });

    assert.equal(res.status, 200);
    assert.equal(typeof res.body.token, 'string');
    assert.equal(res.body.user.email, 'kim@example.com');
    assert.equal(res.body.user.password_hash, undefined);
  });

  it('gives the SAME 401 message for a wrong password and an unknown email', async () => {
    const wrongPassword = await request(app)
      .post('/auth/login')
      .send({ email: 'kim@example.com', password: 'wrongpassword' });
    const unknownEmail = await request(app)
      .post('/auth/login')
      .send({ email: 'nobody@example.com', password: 'password123' });

    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownEmail.status, 401);
    assert.equal(wrongPassword.body.message, unknownEmail.body.message);
  });

  it('login rejects a missing password (400)', async () => {
    const res = await request(app).post('/auth/login').send({ email: 'kim@example.com' });
    assert.equal(res.status, 400);
  });

  it('/auth/me works only with a valid token', async () => {
    const user = await createUser({ email: 'lee@example.com' });
    const token = await loginAs(user);

    // no token
    assert.equal((await request(app).get('/auth/me')).status, 401);

    // garbage
    const garbage = await request(app).get('/auth/me').set(authHeader('garbage'));
    assert.equal(garbage.status, 401);

    // the real thing
    const ok = await request(app).get('/auth/me').set(authHeader(token));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'lee@example.com');
  });

  it('refuses expired, forged and unsigned tokens', async () => {
    const user = await createUser({ email: 'max@example.com' });
    const payload = { sub: String(user.id), role: 'customer' };

    // expired one minute ago
    const expired = jwt.sign(
      { ...payload, exp: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET
    );
    const expiredRes = await request(app).get('/auth/me').set(authHeader(expired));
    assert.equal(expiredRes.status, 401);
    assert.match(expiredRes.body.message, /expired/i);

    // signed with a different secret
    const forged = jwt.sign({ ...payload, role: 'admin' }, 'some-other-secret');
    assert.equal((await request(app).get('/auth/me').set(authHeader(forged))).status, 401);

    // "alg: none": a token claiming that no signature is needed
    const encode = (object) => Buffer.from(JSON.stringify(object)).toString('base64url');
    const unsigned = `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.`;
    assert.equal((await request(app).get('/auth/me').set(authHeader(unsigned))).status, 401);
  });

  it('a token for a deleted user stops working', async () => {
    const user = await createUser({ email: 'gone@example.com' });
    const token = await loginAs(user);
    await pool.query('DELETE FROM users WHERE id = $1', [user.id]);

    const res = await request(app).get('/auth/me').set(authHeader(token));
    assert.equal(res.status, 401);
  });

  it('customers cannot enter admin routes, admins can', async () => {
    const customer = await createUser({ email: 'cust@example.com' });
    const admin = await createUser({ email: 'boss@example.com', role: 'admin' });

    const asCustomer = await request(app)
      .get('/admin/ping')
      .set(authHeader(await loginAs(customer)));
    assert.equal(asCustomer.status, 403);

    const asAdmin = await request(app)
      .get('/admin/ping')
      .set(authHeader(await loginAs(admin)));
    assert.equal(asAdmin.status, 200);

    assert.equal((await request(app).get('/admin/ping')).status, 401);
  });
});