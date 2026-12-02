const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const request = require('supertest');

// SAFETY LOCK: never let the tests touch the real database.
// This runs the moment this file loads, before any query is sent.
if (!/_test$/.test(process.env.DB_NAME ?? '')) {
  throw new Error(
    `Refusing to run tests: DB_NAME is "${process.env.DB_NAME}". ` +
      'The test database name must end with _test. Run the tests with "npm test".'
  );
}

const pool = require('../src/config/db');
const app = require('../src/app');

// Makes sure the tables exist, then empties them and restarts the id numbers at 1
async function resetDatabase() {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(
    'TRUNCATE order_items, orders, payments, cart_items, products, users RESTART IDENTITY CASCADE'
  );
}

// Adds a user straight into the database (faster than going through signup)
async function createUser({ email, password = 'password123', role = 'customer' }) {
  const hash = await bcrypt.hash(password, 4); // 4 rounds is fast, and fine for tests
  const result = await pool.query(
    'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id, email, role',
    [email, hash, role]
  );
  return { ...result.rows[0], password };
}

// Logs a user in through the real login door and returns the token
async function loginAs(user) {
  const response = await request(app)
    .post('/auth/login')
    .send({ email: user.email, password: user.password });
  return response.body.token;
}

// { Authorization: 'Bearer <token>' }
function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

async function createProduct({
  name = 'Test Product',
  description = '',
  price_cents = 1000,
  stock = 10,
  is_active = true,
} = {}) {
  const result = await pool.query(
    `INSERT INTO products (name, description, price_cents, stock, is_active)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [name, description, price_cents, stock, is_active]
  );
  return result.rows[0];
}

// Gives the database connections back so the test process can finish
function closeDatabase() {
  return pool.end();
}

module.exports = {
  app,
  pool,
  request,
  resetDatabase,
  createUser,
  loginAs,
  authHeader,
  createProduct,
  closeDatabase,
};