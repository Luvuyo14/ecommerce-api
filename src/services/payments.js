const pool = require('../config/db');

// Takes what Paystack says about a reference and updates our records, all-or-nothing.
// "tx" is the answer from Paystack's verify call: { status, amount, ... }.
// Both the verify endpoint and the webhook call this, so the rules live in one place.
//
// Returns { outcome, orderId, orderStatus, paymentStatus }.
async function settlePayment(reference, tx) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Lock the payment row, so two messages about the same payment
    // (for example a webhook AND a verify call) take turns.
    const paymentResult = await client.query(
      `SELECT id, order_id, status, amount_cents
       FROM payments
       WHERE reference = $1
       FOR UPDATE`,
      [reference]
    );
    const payment = paymentResult.rows[0];

    if (!payment) {
      await client.query('ROLLBACK');
      return { outcome: 'unknown_reference' };
    }

    // Lock the order too, so it cannot be cancelled in the middle of this.
    const orderResult = await client.query(
      'SELECT id, status, total_cents FROM orders WHERE id = $1 FOR UPDATE',
      [payment.order_id]
    );
    const order = orderResult.rows[0];

    let outcome;
    let paymentStatus = payment.status;
    let orderStatus = order.status;

    if (payment.status === 'success' || payment.status === 'needs_refund') {
      // Already handled. A repeated message must change nothing (idempotent).
      outcome = 'already_processed';
    } else if (tx.status === 'success') {
      const paidAmount = Number(tx.amount);

      if (paidAmount !== payment.amount_cents || payment.amount_cents !== order.total_cents) {
        // The money Paystack received is not the money we asked for.
        paymentStatus = 'needs_refund';
        outcome = 'amount_mismatch';
        console.error(
          `PAYMENT NEEDS REVIEW: reference ${reference}, Paystack amount ${paidAmount}, ` +
            `payment amount ${payment.amount_cents}, order total ${order.total_cents}`
        );
      } else if (order.status === 'pending') {
        // The happy path: right amount, order still waiting for payment.
        paymentStatus = 'success';
        orderStatus = 'paid';
        outcome = 'paid';
      } else {
        // Paid, but the order was cancelled or is already paid.
        paymentStatus = 'needs_refund';
        outcome = 'order_not_pending';
        console.error(
          `PAYMENT NEEDS REFUND: reference ${reference} arrived for order ${order.id}, ` +
            `which is ${order.status}`
        );
      }
    } else if (tx.status === 'failed') {
      paymentStatus = 'failed'; // the order stays pending so the customer can try again
      outcome = 'failed';
    } else {
      // "abandoned", "ongoing", "pending"... the customer has not finished
      outcome = 'not_completed';
    }

    if (paymentStatus !== payment.status) {
      await client.query(
        'UPDATE payments SET status = $1, updated_at = NOW() WHERE id = $2',
        [paymentStatus, payment.id]
      );
    }
    if (orderStatus !== order.status) {
      await client.query(
        'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2',
        [orderStatus, order.id]
      );
    }

    await client.query('COMMIT');
    return { outcome, orderId: order.id, orderStatus, paymentStatus };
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

module.exports = { settlePayment };