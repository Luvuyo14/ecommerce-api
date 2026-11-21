const pool = require('../config/db');
const { parseId, getPagination, pageInfo, serverError } = require('../utils/helpers');

// The only values we accept for ?status=...
const ORDER_STATUSES = ['pending', 'paid', 'failed', 'cancelled'];
const PAYMENT_STATUSES = ['initiated', 'success', 'failed', 'needs_refund'];

// Reads ?status=... and checks it against the allowed list.
// Returns { value } (value is null when no filter was given) or { error }.
function readStatusFilter(query, allowed) {
  const raw = query.status;

  if (raw === undefined || raw === '') return { value: null };

  if (typeof raw === 'string' && allowed.includes(raw)) return { value: raw };

  return { error: `status must be one of: ${allowed.join(', ')}.` };
}

// GET /admin/orders?status=paid&page=1&limit=10  → every customer's orders
async function listAllOrders(req, res) {
  try {
    const filter = readStatusFilter(req.query, ORDER_STATUSES);
    if (filter.error) {
      return res.status(400).json({ message: filter.error });
    }

    const { page, limit, offset } = getPagination(req.query);

    // "$1::text IS NULL OR ..." means: no filter given, so match everything.
    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM orders o
       WHERE ($1::text IS NULL OR o.status = $1::text)`,
      [filter.value]
    );
    const total = countResult.rows[0].total;

    const result = await pool.query(
      `SELECT o.id, o.status, o.total_cents, o.created_at,
              u.id AS user_id, u.email AS user_email,
              (SELECT COALESCE(SUM(oi.quantity), 0)::int
               FROM order_items oi
               WHERE oi.order_id = o.id) AS item_count
       FROM orders o
       JOIN users u ON u.id = o.user_id
       WHERE ($1::text IS NULL OR o.status = $1::text)
       ORDER BY o.id DESC
       LIMIT $2 OFFSET $3`,
      [filter.value, limit, offset]
    );

    return res.json({
      data: result.rows,
      pagination: pageInfo(page, limit, total),
    });
  } catch (error) {
    return serverError(res, 'Admin list orders error', error);
  }
}

// GET /admin/orders/:id  → any order, with its items, customer and payments
async function getAnyOrder(req, res) {
  try {
    const orderId = parseId(req.params.id);
    if (orderId === null) {
      return res.status(400).json({ message: 'Order id must be a positive whole number.' });
    }

    const orderResult = await pool.query(
      `SELECT o.id, o.status, o.total_cents, o.created_at, o.updated_at,
              u.id AS user_id, u.email AS user_email
       FROM orders o
       JOIN users u ON u.id = o.user_id
       WHERE o.id = $1`,
      [orderId]
    );
    const order = orderResult.rows[0];

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    // The items and the payments do not depend on each other,
    // so we ask for both at the same time.
    const [itemsResult, paymentsResult] = await Promise.all([
      pool.query(
        `SELECT product_id, product_name, unit_price_cents, quantity
         FROM order_items
         WHERE order_id = $1
         ORDER BY id`,
        [orderId]
      ),
      pool.query(
        `SELECT id, reference, amount_cents, status, created_at, updated_at
         FROM payments
         WHERE order_id = $1
         ORDER BY id`,
        [orderId]
      ),
    ]);

    return res.json({
      data: {
        ...order,
        items: itemsResult.rows.map((item) => ({
          ...item,
          line_total_cents: item.unit_price_cents * item.quantity,
        })),
        payments: paymentsResult.rows,
      },
    });
  } catch (error) {
    return serverError(res, 'Admin get order error', error);
  }
}

// GET /admin/payments?status=needs_refund&page=1&limit=10  → every payment attempt
async function listAllPayments(req, res) {
  try {
    const filter = readStatusFilter(req.query, PAYMENT_STATUSES);
    if (filter.error) {
      return res.status(400).json({ message: filter.error });
    }

    const { page, limit, offset } = getPagination(req.query);

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM payments p
       WHERE ($1::text IS NULL OR p.status = $1::text)`,
      [filter.value]
    );
    const total = countResult.rows[0].total;

    const result = await pool.query(
      `SELECT p.id, p.order_id, p.reference, p.amount_cents, p.status,
              p.created_at, p.updated_at,
              u.email AS user_email
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       JOIN users u ON u.id = o.user_id
       WHERE ($1::text IS NULL OR p.status = $1::text)
       ORDER BY p.id DESC
       LIMIT $2 OFFSET $3`,
      [filter.value, limit, offset]
    );

    return res.json({
      data: result.rows,
      pagination: pageInfo(page, limit, total),
    });
  } catch (error) {
    return serverError(res, 'Admin list payments error', error);
  }
}

module.exports = { listAllOrders, getAnyOrder, listAllPayments };