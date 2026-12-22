# E-Commerce API

[![CI](https://github.com/Luvuyo14/ecommerce-api/actions/workflows/ci.yml/badge.svg)](https://github.com/Luvuyo14/ecommerce-api/actions/workflows/ci.yml)

**Live demo:** <https://ecommerce-api-1-z86a.onrender.com/docs>

**Frontend:** [ecommerce-web](https://github.com/Luvuyo14/ecommerce-web) is a small shop that uses this API. Live at <https://luvuyo14.github.io/ecommerce-web/>.

> The demo runs on a free plan, so the first request after a quiet period can take about a minute while the server wakes up. Payments use Paystack **test mode**, so no real money moves.

### Try it in two minutes

1. Open the live docs link above.
2. **POST /auth/signup** to create an account, then **POST /auth/login** and copy the `token`.
3. Click **Authorize** and paste the token.
4. **GET /products**, then **POST /cart/items** with a `product_id`, then **POST /checkout**.
5. **POST /orders/{id}/pay**, open the `authorization_url` and pay with the Paystack test card `4084 0840 8408 4081` (CVV `408`, any future expiry).
6. **GET /payments/verify/{reference}**. The order is now `paid`.

A REST API for an online shop: accounts, products, a shopping cart, checkout, payments with Paystack and an admin side. Built step by step as a learning project.

**Live documentation:** start the server and open <http://localhost:3000/docs>.

## What it does

- Sign up and log in with JWT (JSON Web Token) authentication
- Browse and search products, with pagination (no login needed)
- Add and remove products in a personal shopping cart
- Check out: the cart becomes an order in one all-or-nothing database transaction
- Pay for orders through Paystack, confirmed by asking Paystack directly and by signed webhooks
- Admin side: manage products, prices and stock; see all orders and payments; low-stock list, sales numbers and customers

## Built with

Node.js, Express 5, PostgreSQL, JSON Web Tokens, bcrypt, Paystack, Helmet, CORS, express-rate-limit, Swagger UI. Tests use the built-in Node test runner and Supertest.

## Getting started

You need Node.js (LTS), PostgreSQL and Git.

1. Install the packages:

   ```
   npm install
   ```

2. Create two databases, one for development and one for the automated tests:

   ```
   psql -U postgres -c "CREATE DATABASE ecommerce_db;"
   psql -U postgres -c "CREATE DATABASE ecommerce_test;"
   ```

3. Copy `.env.example` to `.env` and fill in the values (see the table below). Copy `.env.test.example` to `.env.test` and fill in your database password.

4. Create the tables, and optionally add sample products:

   ```
   psql -U postgres -d ecommerce_db -f db/schema.sql
   psql -U postgres -d ecommerce_db -f db/seed.sql
   ```

5. Start the server:

   ```
   npm run dev
   ```

6. Check that it works: <http://localhost:3000/health>

Run `db/seed.sql` only once, because running it again adds the products twice.

### Making the first admin

Signup always creates a customer, on purpose. Sign up normally, then promote the account directly in the database:

```
psql -U postgres -d ecommerce_db -c "UPDATE users SET role = 'admin' WHERE email = 'you@example.com';"
```

## Settings (`.env`)

| Name                                                      | What it is                                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `PORT`                                                    | The port the server listens on (default 3000)                                              |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | How to reach PostgreSQL                                                                    |
| `JWT_SECRET`                                              | A long random secret used to sign login tokens. The server refuses to start without it.    |
| `JWT_EXPIRES_IN`                                          | How long a login lasts, for example `1d`                                                   |
| `PAYSTACK_SECRET_KEY`                                     | Your Paystack secret key. Use a `sk_test_` key while developing.                           |
| `PAYSTACK_CALLBACK_URL`                                   | Optional. Where Paystack sends customers after paying (your frontend).                     |
| `CORS_ORIGINS`                                            | Comma-separated list of websites allowed to call the API from a browser. Empty means none. |
| `DOCS_ENABLED`                                            | Set to `false` to switch off the `/docs` page                                              |

Never commit `.env` or `.env.test`. They are listed in `.gitignore`.

## Scripts

| Command       | What it does                                                   |
| ------------- | -------------------------------------------------------------- |
| `npm run dev` | Starts the server and restarts it when a file changes          |
| `npm start`   | Starts the server                                              |
| `npm test`    | Runs all automated tests against the `ecommerce_test` database |

The tests refuse to run unless the database name ends in `_test`, so they can never touch your real data.

## Project structure

```
db/          schema.sql (tables and indexes) and seed.sql (sample products)
docs/        openapi.js, the description of every endpoint (shown at /docs)
scripts/     small helper scripts, such as a webhook tester and a race-condition test
src/
  config/        database connection
  controllers/   the logic behind each endpoint
  middleware/    login and admin checks, rate limiting
  routes/        which URL goes to which controller
  services/      Paystack client and the single place that marks orders paid
  utils/         shared helpers
  app.js         builds the Express app
  server.js      starts the server
tests/       automated tests
```

## How the important parts work

- **Passwords** are hashed with bcrypt. Plain passwords are never stored.
- **Login** returns a JWT. Protected routes check it, then load the user from the database, so deleted users and changed roles take effect immediately.
- **Roles:** `customer` and `admin`. Nobody can choose their own role at signup.
- **Money** is stored and sent as whole numbers of the smallest unit (cents). 24999 means 249.99.
- **Checkout** locks the product rows it is buying, so two people cannot buy the last item at the same time. Prices are copied into the order, so later price changes do not rewrite history.
- **Payments:** the server never trusts the browser. It asks Paystack for the real status, checks that the amount equals the order total, and does this in one place that is safe to repeat, so duplicate webhooks change nothing. Webhooks are verified with an HMAC signature.
- **Soft delete:** removing a product only hides it, so old orders can still refer to it.
- **Safety nets:** rate limits (strict for logins and signups), security headers, a CORS allow-list, a 10 KB body limit and JSON error answers.

## Errors

Every error answer looks like this:

```json
{ "code": "EMAIL_TAKEN", "message": "An account with this email already exists.", "field": "email" }
```

- `code` is a stable name that programs can rely on. It never changes.
- `message` is a sentence for people and may be reworded at any time.
- `field` names the input a problem belongs to, when there is one.

All the codes are listed in `src/utils/errors.js` and in the interactive docs at `/docs`. A test checks that the two lists match, and that every code used in the source exists.
## Before going live

- [ ] Set `NODE_ENV=production`, and run behind HTTPS.
- [ ] If the server sits behind a proxy or load balancer, configure Express's `trust proxy` setting. Otherwise every visitor looks like the same address to the rate limiter.
- [ ] Put secrets in your host's environment settings, never in the repository. Use a **new, long, random** `JWT_SECRET`.
- [ ] Use a managed PostgreSQL with automatic backups, and a database user with limited rights instead of `postgres`.
- [ ] Do not load `seed.sql` in production, and create the first admin by hand.
- [ ] Replace `db/schema.sql` runs with proper database migrations before you change a live table.
- [ ] Set `CORS_ORIGINS` to your real website address only.
- [ ] Rate limit counters live in memory. With more than one server copy, move them to a shared store such as Redis.
- [ ] Paystack: follow Paystack's go-live steps, use live keys only on the live server, and set the live webhook URL to `https://YOUR-DOMAIN/webhooks/paystack` in the Paystack dashboard.
- [ ] Decide what to do with payments marked `needs_refund` (see `GET /admin/payments?status=needs_refund`), and add a way to expire unpaid orders so they do not hold stock forever.
- [ ] Decide whether `/docs` should stay public (`DOCS_ENABLED`).
- [ ] Add logging and monitoring, and make sure no secrets or full tokens are ever logged.
- [ ] Run `npm audit` and update packages regularly.
- [ ] Check the privacy rules that apply where you and your customers live, because you store emails and order history.
