const pool = require('../config/db');
const { ORDER_EXPIRY_MINUTES, PAYMENT_GRACE_MINUTES } = require('../config/orders');

const BATCH_SIZE = 50; // how many orders one sweep handles

// "Stale" means: still pending, older than the expiry time, and no payment was started recently.
// $1 = the expiry in minutes, $2 = the grace time in minutes.
const STALE = `
  o.status = 'pending'
  AND o.created_at < NOW() - make_interval(mins => $1::int)
  AND NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.order_id = o.id
      AND p.status = 'initiated'
      AND p.created_at > NOW() - make_interval(mins => $2::int)
  )`;

// Cancels ONE stale order and puts its items back on the shelf, in its own small transaction.
// Gives back true if it did, false if the order was not (or no longer) stale or is busy.
async function expireOne(orderId) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock the order and check AGAIN that it is still stale.
    // SKIP LOCKED: if somebody is busy with it (paying, cancelling, another sweep), leave it alone.
    const locked = await client.query(
      `SELECT o.id
       FROM orders o
       WHERE o.id = $3::int AND ${STALE}
       FOR UPDATE OF o SKIP LOCKED`,
      [ORDER_EXPIRY_MINUTES, PAYMENT_GRACE_MINUTES, orderId]
    );

    if (locked.rows.length === 0) {
      await client.query('ROLLBACK');
      return false;
    }

    // Put every item back on the shelf. Products are touched in id order, which is the same
    // order checkout locks them in, so two of these can never wait on each other forever.
    const items = await client.query(
      'SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
      [orderId]
    );
    for (const item of items.rows) {
      await client.query(
        'UPDATE products SET stock = stock + $1, updated_at = NOW() WHERE id = $2',
        [item.quantity, item.product_id]
      );
    }

    await client.query(
      `UPDATE orders
       SET status = 'cancelled', cancel_reason = 'expired', updated_at = NOW()
       WHERE id = $1`,
      [orderId]
    );

    await client.query('COMMIT');
    return true;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Rollback error:', rollbackError.message);
    }
    throw error;
  } finally {
    client.release();
  }
}

// Cancels the old unpaid orders (up to "limit" of them) and returns how many it cancelled.
async function expireStaleOrders(limit = BATCH_SIZE) {
  const candidates = await pool.query(
    `SELECT o.id
     FROM orders o
     WHERE ${STALE}
     ORDER BY o.id
     LIMIT $3::int`,
    [ORDER_EXPIRY_MINUTES, PAYMENT_GRACE_MINUTES, limit]
  );

  let expired = 0;

  for (const { id } of candidates.rows) {
    try {
      if (await expireOne(id)) expired += 1;
    } catch (error) {
      // One bad order must not stop the others. It will be tried again at the next sweep.
      console.error(`Could not expire order ${id}:`, error.message || error.code || error);
    }
  }

  return expired;
}

module.exports = { expireStaleOrders, BATCH_SIZE };