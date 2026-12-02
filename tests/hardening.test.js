const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { app, request, closeDatabase } = require('./helpers');
const { createLimiter } = require('../src/middleware/rateLimit');

describe('hardening', () => {
  after(closeDatabase);

  it('sends security headers and does not advertise Express', async () => {
    const res = await request(app).get('/health');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(res.headers['content-security-policy']);
  });

  describe('CORS', () => {
    it('allows a website that is on the list', async () => {
      const res = await request(app).get('/products').set('Origin', 'http://localhost:5173');
      assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
    });

    it('does not allow a website that is not on the list', async () => {
      const res = await request(app).get('/products').set('Origin', 'https://evil.example');
      assert.equal(res.headers['access-control-allow-origin'], undefined);
    });

    it('answers the browser\'s "may I?" question (preflight) for an allowed website', async () => {
      const res = await request(app)
        .options('/cart')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'authorization,content-type');

      assert.equal(res.status, 204);
      assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
      assert.match(res.headers['access-control-allow-methods'], /POST/);
    });
  });

  describe('request handling', () => {
    it('answers unknown routes with JSON', async () => {
      const res = await request(app).get('/nothing-here');
      assert.equal(res.status, 404);
      assert.equal(res.body.message, 'Route not found.');
    });

    it('answers broken JSON with 400', async () => {
      const res = await request(app)
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email": ');
      assert.equal(res.status, 400);
      assert.match(res.body.message, /not valid JSON/);
    });

    it('answers a body over 10 KB with 413', async () => {
      const res = await request(app)
        .post('/auth/login')
        .send({ email: 'x'.repeat(20000), password: 'password123' });
      assert.equal(res.status, 413);
    });
  });

  describe('rate limiting', () => {
    // A tiny app with a tiny limit, so we can try it in a split second.
    // "skip: () => false" turns the limiter on even though tests switch it off.
    function miniApp(limiterOptions) {
      const mini = express();
      mini.use(createLimiter({ windowMs: 60 * 1000, skip: () => false, ...limiterOptions }));
      mini.get('/ok', (req, res) => res.json({ ok: true }));
      mini.get('/bad', (req, res) => res.status(401).json({ ok: false }));
      return mini;
    }

    it('answers 429 with a Retry-After header after too many requests', async () => {
      const mini = miniApp({ limit: 2, message: 'Slow down!' });

      assert.equal((await request(mini).get('/ok')).status, 200);
      assert.equal((await request(mini).get('/ok')).status, 200);

      const blocked = await request(mini).get('/ok');
      assert.equal(blocked.status, 429);
      assert.equal(blocked.body.message, 'Slow down!');
      assert.ok(blocked.headers['retry-after']);
    });

    it('with skipSuccessfulRequests, only failures are counted (like our login limiter)', async () => {
      const mini = miniApp({ limit: 2, skipSuccessfulRequests: true });

      for (let i = 0; i < 5; i += 1) {
        assert.equal((await request(mini).get('/ok')).status, 200); // never counted
      }

      assert.equal((await request(mini).get('/bad')).status, 401);
      assert.equal((await request(mini).get('/bad')).status, 401);
      assert.equal((await request(mini).get('/bad')).status, 429); // third failure is blocked
    });
  });
});