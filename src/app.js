const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const openapi = require('../docs/openapi');
const pool = require('./config/db');
const { generalLimiter } = require('./middleware/rateLimit');
const { errorShape } = require('./middleware/errorShape');
const { authenticate } = require('./middleware/auth');
const { idempotent } = require('./middleware/idempotency');
const { sendError } = require('./utils/errors');
const { checkout } = require('./controllers/orders.controller');
const { paystackWebhook } = require('./controllers/webhooks.controller');
const authRoutes = require('./routes/auth.routes');
const adminRoutes = require('./routes/admin.routes');
const productRoutes = require('./routes/products.routes');
const cartRoutes = require('./routes/cart.routes');
const orderRoutes = require('./routes/orders.routes');
const paymentRoutes = require('./routes/payments.routes');

// The websites allowed to call this API from a browser, from .env:
// CORS_ORIGINS=http://localhost:5173,https://myshop.example
// Empty means "no website", which is the safe default. Postman is not affected.
const allowedOrigins = (process.env.CORS_ORIGINS ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const app = express();

// Behind a hosting service's proxy, every request seems to come from the proxy itself.
// TRUST_PROXY=1 tells Express to read the visitor's real address from the proxy's header,
// so the rate limiter counts each visitor separately. Leave it empty on your own computer.
const trustProxy = Number.parseInt(process.env.TRUST_PROXY ?? '', 10);
if (Number.isInteger(trustProxy) && trustProxy > 0) {
  app.set('trust proxy', trustProxy);
}

// Every error answer gets a "code" (see src/utils/errors.js).
// It comes first, so it also covers the webhook, the rate limiter and the safety nets below.
app.use(errorShape);

// The Paystack webhook comes FIRST and alone:
//  - it needs the raw body for the signature check (so before express.json()),
//  - it is called by Paystack's servers, not by browsers, so no CORS,
//  - it is protected by its signature, so the request counter must not block Paystack.
app.post(
  '/webhooks/paystack',
  express.raw({ type: 'application/json' }),
  paystackWebhook
);

// The API documentation page. Turn it off with DOCS_ENABLED=false in .env.
// It sits ABOVE helmet() on purpose: Swagger UI brings its own scripts and styles, and
// helmet's strict default rules for pages could stop them from loading. This page only
// shows documentation and holds no secrets.
if (process.env.DOCS_ENABLED !== 'false') {
  app.get('/docs.json', (req, res) => res.json(openapi));
  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(openapi, {
      customSiteTitle: 'E-Commerce API docs',
      swaggerOptions: { validatorUrl: null }, // do not call an outside "validator" website
    })
  );
}

// Security headers on every answer
app.use(helmet());

// CORS before the limiter, so even a "429 Too Many Requests" answer carries the CORS
// headers and a browser app can read it. "origin: false" means no website is allowed.
app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : false }));

// Count requests per address
app.use(generalLimiter);

// Lets the server understand JSON sent to it, but nothing bigger than 10 KB
app.use(express.json({ limit: '10kb' }));

// Health check: "Are you alive? Can you reach the database?"
app.get('/health', async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() AS time');
    res.json({
      status: 'ok',
      message: 'The server is alive and the database answered!',
      databaseTime: result.rows[0].time,
    });
  } catch (error) {
    console.error('Database error:', error.message || error.code || error);
    res.status(500).json({
      status: 'error',
      message: 'The server is alive, but the database is not reachable.',
    });
  }
});

// The front door: visitors who open just the address land on the documentation page.
app.get('/', (req, res) => {
  if (process.env.DOCS_ENABLED !== 'false') {
    return res.redirect('/docs');
  }
  res.json({ message: 'E-Commerce API. See the README for how to use it.' });
});

// Everything in auth.routes.js starts with /auth
app.use('/auth', authRoutes);

// Everything in admin.routes.js starts with /admin (admins only)
app.use('/admin', adminRoutes);

// Everything in products.routes.js starts with /products (public)
app.use('/products', productRoutes);

// Everything in cart.routes.js starts with /cart (logged-in users only)
app.use('/cart', cartRoutes);

// Checkout: turn my cart into an order (logged-in users only).
// "idempotent" makes a repeated request (same Idempotency-Key) safe.
app.post('/checkout', authenticate, idempotent, checkout);

// Everything in orders.routes.js starts with /orders (logged-in users only)
app.use('/orders', orderRoutes);

// Everything in payments.routes.js starts with /payments (logged-in users only)
app.use('/payments', paymentRoutes);

// Safety net 1: no route matched, so answer with JSON instead of an HTML page
app.use((req, res) => {
  sendError(res, 'ROUTE_NOT_FOUND', 'Route not found.');
});

// Safety net 2: something threw an error and nobody caught it.
// (Express knows this is an error handler because it has FOUR inputs.)
app.use((err, req, res, next) => {
  // Broken JSON in the request body, for example a missing quote
  if (err.type === 'entity.parse.failed') {
    return sendError(res, 'INVALID_JSON', 'The request body is not valid JSON.');
  }

  // A body bigger than our 10 KB limit
  if (err.type === 'entity.too.large') {
    return sendError(res, 'BODY_TOO_LARGE', 'The request body is too large.');
  }

  console.error('Unexpected error:', err.message);
  return sendError(res, 'INTERNAL_ERROR', 'Something went wrong. Please try again later.');
});

module.exports = app;