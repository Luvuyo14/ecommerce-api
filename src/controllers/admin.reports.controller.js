const pool = require('../config/db');
const { getPagination, pageInfo, serverError } = require('../utils/helpers');

const LOW_STOCK_DEFAULT = 5;       // "low" means 5 or fewer, unless the admin says otherwise
const MAX_THRESHOLD = 1000000;
const ORDER_STATUSES = ['pending', 'paid', 'failed', 'cancelled'];

// GET /admin/inventory/low-stock?threshold=5&page=1&limit=10
// Active products that are running out, emptiest first.
async function lowStock(req, res) {
  try {
    // Read the threshold. If it was given, it must be a whole number from 0 up.
    let threshold = LOW_STOCK_DEFAULT;

    if (req.query.threshold !== undefined) {
      const raw = req.query.threshold;
      const number = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;

      if (!Number.isInteger(number) || number < 0 || number > MAX_THRESHOLD) {
        return res.status(400).json({
          message: `threshold must be a whole number from 0 to ${MAX_THRESHOLD}.`,
        });
      }
      threshold = number;
    }

    const { page, limit, offset } = getPagination(req.query);

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM products
       WHERE is_active = TRUE AND stock <= $1`,
      [threshold]
    );
    const total = countResult.rows[0].total;

    const result = await pool.query(
      `SELECT id, name, stock, price_cents
       FROM products
       WHERE is_active = TRUE AND stock <= $1
       ORDER BY stock ASC, id ASC
       LIMIT $2 OFFSET $3`,
      [threshold, limit, offset]
    );

    return res.json({
      threshold,
      data: result.rows,
      pagination: pageInfo(page, limit, total),
    });
  } catch (error) {
    return serverError(res, 'Low stock error', error);
  }
}

// GET /admin/stats  → the shopkeeper's dashboard numbers
async function stats(req, res) {
  try {
    // These questions do not depend on each other, so we ask them all at once.
    const [ordersResult, recentRevenueResult, usersResult, productsResult, paymentsResult] =
      await Promise.all([
        // Orders and money per status. ::bigint turns SUM's "numeric" back into a number.
        pool.query(
          `SELECT status,
                  COUNT(*)::int AS count,
                  COALESCE(SUM(total_cents), 0)::bigint AS total_cents
           FROM orders
           GROUP BY status`
        ),
        // Money from orders that became paid in the last 30 days.
        // (updated_at is when the status last changed, which is when it was paid.)
        pool.query(
          `SELECT COALESCE(SUM(total_cents), 0)::bigint AS total_cents
           FROM orders
           WHERE status = 'paid' AND updated_at >= NOW() - INTERVAL '30 days'`
        ),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE role = 'customer')::int AS customers,
                  COUNT(*) FILTER (WHERE role = 'admin')::int AS admins
           FROM users`
        ),
        pool.query(
          `SELECT COUNT(*) FILTER (WHERE is_active)::int AS active,
                  COUNT(*) FILTER (WHERE NOT is_active)::int AS hidden,
                  COUNT(*) FILTER (WHERE is_active AND stock = 0)::int AS out_of_stock,
                  COUNT(*) FILTER (WHERE is_active AND stock <= $1)::int AS low_stock
           FROM products`,
          [LOW_STOCK_DEFAULT]
        ),
        pool.query(
          `SELECT COUNT(*)::int AS needing_refund
           FROM payments
           WHERE status = 'needs_refund'`
        ),
      ]);

    // Start every status at zero, so the answer always has the same shape
    // even when there are no orders of some kind yet.
    const byStatus = {};
    for (const status of ORDER_STATUSES) {
      byStatus[status] = { count: 0, total_cents: 0 };
    }
    for (const row of ordersResult.rows) {
      byStatus[row.status] = { count: row.count, total_cents: row.total_cents };
    }

    return res.json({
      data: {
        orders: { by_status: byStatus },
        revenue: {
          total_paid_cents: byStatus.paid.total_cents,
          last_30_days_cents: recentRevenueResult.rows[0].total_cents,
        },
        users: usersResult.rows[0],
        products: { ...productsResult.rows[0], low_stock_threshold: LOW_STOCK_DEFAULT },
        payments: paymentsResult.rows[0],
      },
    });
  } catch (error) {
    return serverError(res, 'Stats error', error);
  }
}

// GET /admin/users?page=1&limit=10  → who has signed up, and how much they have spent
async function listUsers(req, res) {
  try {
    const { page, limit, offset } = getPagination(req.query);

    const countResult = await pool.query('SELECT COUNT(*)::int AS total FROM users');
    const total = countResult.rows[0].total;

    // We list the safe columns by name. password_hash is NEVER selected.
    const result = await pool.query(
      `SELECT u.id, u.email, u.role, u.created_at,
              COUNT(o.id)::int AS order_count,
              COALESCE(SUM(o.total_cents) FILTER (WHERE o.status = 'paid'), 0)::bigint
                AS paid_total_cents
       FROM users u
       LEFT JOIN orders o ON o.user_id = u.id
       GROUP BY u.id
       ORDER BY u.id
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );

    return res.json({
      data: result.rows,
      pagination: pageInfo(page, limit, total),
    });
  } catch (error) {
    return serverError(res, 'List users error', error);
  }
}

module.exports = { lowStock, stats, listUsers };