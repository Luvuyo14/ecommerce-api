const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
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
const { ERROR_CODES, sendError, defaultCodeFor } = require('../src/utils/errors');
const { errorShape } = require('../src/middleware/errorShape');
const spec = require('../docs/openapi');

// A stand-in for Express's "res", so sendError can be tried on its own
function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

// Every .js file under a folder
function sourceFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}

describe('the error format', () => {
  describe('the list of codes', () => {
    it('is sound: upper case names with a real error status', () => {
      for (const [code, status] of Object.entries(ERROR_CODES)) {
        assert.match(code, /^[A-Z][A-Z0-9_]*$/, `${code} is not UPPER_SNAKE_CASE`);
        assert.ok(Number.isInteger(status) && status >= 400 && status <= 599, `${code} has a bad status`);
      }
    });

    it('has a general code for every common status', () => {
      for (const status of [400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503]) {
        assert.ok(ERROR_CODES[defaultCodeFor(status)] === status, `no general code for ${status}`);
      }
    });

    it('is exactly what the API documentation lists', () => {
      assert.deepEqual(spec.components.schemas.Error.properties.code.enum, Object.keys(ERROR_CODES));
    });

    it('is the only place codes come from: every code used in the source exists', () => {
      const used = new Set();
      for (const file of sourceFiles(path.join(__dirname, '..', 'src'))) {
        const text = fs.readFileSync(file, 'utf8');
        for (const match of text.matchAll(/sendError\(\s*res\s*,\s*'([A-Za-z0-9_]+)'/g)) {
          used.add(match[1]);
        }
      }

      assert.ok(used.size > 0);
      for (const code of used) {
        assert.ok(Object.hasOwn(ERROR_CODES, code), `the source uses an unknown code: ${code}`);
      }
    });
  });

  describe('sendError', () => {
    it('takes the status from the list and sends code, message and extras', () => {
      const res = fakeResponse();
      sendError(res, 'EMAIL_TAKEN', 'Taken.', { field: 'email' });

      assert.equal(res.statusCode, 409);
      assert.deepEqual(res.body, { code: 'EMAIL_TAKEN', message: 'Taken.', field: 'email' });
    });

    it('refuses an unknown code while we are developing, so typos cannot hide', () => {
      assert.throws(() => sendError(fakeResponse(), 'EMAIL_TAKN', 'Taken.'), /Unknown error code/);
    });
  });

  describe('the safety net (errorShape)', () => {
    function miniApp() {
      const mini = express();
      mini.use(errorShape);
      mini.get('/limited', (req, res) => res.status(429).json({ message: 'Slow down.' }));
      mini.get('/teapot', (req, res) => res.status(418).json({ message: 'Odd.' }));
      mini.get('/named', (req, res) => res.status(409).json({ code: 'MY_OWN_CODE', message: 'Mine.' }));
      mini.get('/fine', (req, res) => res.status(200).json({ message: 'All good.' }));
      return mini;
    }

    it('gives an answer without a code the general code for its status', async () => {
      const res = await request(miniApp()).get('/limited');
      assert.equal(res.body.code, 'TOO_MANY_REQUESTS');
      assert.equal(res.body.message, 'Slow down.');
    });

    it('falls back to BAD_REQUEST for a status it does not know', async () => {
      const res = await request(miniApp()).get('/teapot');
      assert.equal(res.body.code, 'BAD_REQUEST');
    });

    it('leaves an answer that already has a code alone', async () => {
      const res = await request(miniApp()).get('/named');
      assert.equal(res.body.code, 'MY_OWN_CODE');
    });

    it('leaves successful answers alone', async () => {
      const res = await request(miniApp()).get('/fine');
      assert.deepEqual(res.body, { message: 'All good.' });
    });
  });

  describe('on the real API', () => {
    let sam;
    let samToken;
    let kimsOrderId;
    let ghostToken;

    beforeEach(async () => {
      await resetDatabase();
      sam = await createUser({ email: 'sam@example.com' });
      samToken = await loginAs(sam);

      const kim = await createUser({ email: 'kim@example.com' });
      const order = await pool.query(
        "INSERT INTO orders (user_id, status, total_cents) VALUES ($1, 'pending', 100) RETURNING id",
        [kim.id]
      );
      kimsOrderId = order.rows[0].id;

      // A real login for an account that then disappears
      const ghost = await createUser({ email: 'ghost@example.com' });
      ghostToken = await loginAs(ghost);
      await pool.query('DELETE FROM users WHERE id = $1', [ghost.id]);
    });

    after(closeDatabase);

    it('every error answer has a code and a message, with the right code and field', async () => {
      await createProduct({ name: 'Webcam', stock: 0 });

      const expired = jwt.sign(
        { sub: String(sam.id), role: 'customer', exp: Math.floor(Date.now() / 1000) - 60 },
        process.env.JWT_SECRET
      );

      const signup = (body) => () => request(app).post('/auth/signup').send(body);

      const probes = [
        // the request itself
        { name: 'unknown route', call: () => request(app).get('/nothing-here'), status: 404, code: 'ROUTE_NOT_FOUND' },
        {
          name: 'broken JSON',
          call: () =>
            request(app).post('/auth/login').set('Content-Type', 'application/json').send('{"email": '),
          status: 400,
          code: 'INVALID_JSON',
        },
        {
          name: 'body too large',
          call: () => request(app).post('/auth/login').send({ email: 'x'.repeat(20000), password: 'password123' }),
          status: 413,
          code: 'BODY_TOO_LARGE',
        },

        // tokens and permissions
        { name: 'no token', call: () => request(app).get('/auth/me'), status: 401, code: 'AUTH_REQUIRED' },
        {
          name: 'garbage token',
          call: () => request(app).get('/auth/me').set(authHeader('garbage')),
          status: 401,
          code: 'INVALID_TOKEN',
        },
        {
          name: 'expired token',
          call: () => request(app).get('/auth/me').set(authHeader(expired)),
          status: 401,
          code: 'TOKEN_EXPIRED',
        },
        {
          name: 'token of a deleted account',
          call: () => request(app).get('/auth/me').set(authHeader(ghostToken)),
          status: 401,
          code: 'ACCOUNT_NOT_FOUND',
        },
        {
          name: 'a customer on an admin door',
          call: () => request(app).get('/admin/ping').set(authHeader(samToken)),
          status: 403,
          code: 'ADMIN_ONLY',
        },

        // accounts and login: the specific codes, and the field they belong to
        {
          name: 'bad email',
          call: signup({ email: 'notanemail', password: 'password123' }),
          status: 400,
          code: 'INVALID_EMAIL',
          field: 'email',
        },
        {
          name: 'password too short',
          call: signup({ email: 'a@example.com', password: 'short' }),
          status: 400,
          code: 'PASSWORD_TOO_SHORT',
          field: 'password',
        },
        {
          name: 'password too long',
          call: signup({ email: 'a@example.com', password: 'x'.repeat(73) }),
          status: 400,
          code: 'PASSWORD_TOO_LONG',
          field: 'password',
        },
        {
          name: 'email already taken',
          call: signup({ email: 'sam@example.com', password: 'password123' }),
          status: 409,
          code: 'EMAIL_TAKEN',
          field: 'email',
        },
        {
          name: 'login without a password',
          call: () => request(app).post('/auth/login').send({ email: 'sam@example.com' }),
          status: 400,
          code: 'MISSING_CREDENTIALS',
        },
        {
          // No "field": naming one would tell attackers which emails have accounts
          name: 'wrong password',
          call: () => request(app).post('/auth/login').send({ email: 'sam@example.com', password: 'wrongpassword' }),
          status: 401,
          code: 'INVALID_CREDENTIALS',
        },
        {
          name: 'unknown email',
          call: () => request(app).post('/auth/login').send({ email: 'nobody@example.com', password: 'password123' }),
          status: 401,
          code: 'INVALID_CREDENTIALS',
        },

        // parts of the API that still use the general codes
        { name: 'bad product id', call: () => request(app).get('/products/abc'), status: 400, code: 'BAD_REQUEST' },
        { name: 'missing product', call: () => request(app).get('/products/99999'), status: 404, code: 'NOT_FOUND' },
        {
          name: 'empty cart at checkout',
          call: () => request(app).post('/checkout').set(authHeader(samToken)),
          status: 400,
          code: 'BAD_REQUEST',
        },
        {
          name: "somebody else's order",
          call: () => request(app).get(`/orders/${kimsOrderId}`).set(authHeader(samToken)),
          status: 404,
          code: 'NOT_FOUND',
        },
        {
          name: 'the Paystack webhook without a signature',
          call: () =>
            request(app).post('/webhooks/paystack').set('Content-Type', 'application/json').send('{}'),
          status: 401,
          code: 'UNAUTHORIZED',
        },
      ];

      for (const probe of probes) {
        const res = await probe.call();

        assert.equal(res.status, probe.status, `${probe.name}: status`);
        assert.equal(res.body.code, probe.code, `${probe.name}: code`);
        assert.equal(typeof res.body.message, 'string', `${probe.name}: message`);
        assert.equal(res.body.field, probe.field, `${probe.name}: field`);
      }
    });
  });
});