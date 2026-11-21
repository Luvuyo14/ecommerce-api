const crypto = require('crypto');
const pool = require('../config/db');
const {
  isConfigured,
  initializeTransaction,
  verifyTransaction,
} = require('../services/paystack');
const { settlePayment } = require('../services/payments');

const MAX_ID = 2147483647; // the biggest number PostgreSQL's SERIAL can hold

// Paystack only allows letters, digits, dash, dot and equals in a reference
const REFERENCE_PATTERN = /^[A-Za-z0-9.=-]{1,100}$/;

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id >= 1 && id <= MAX_ID ? id : null;
}

function serverError(res, label, error) {
  console.error(`${label}:`, error.message);
  return res
    .status(500)
    .json({ message: 'Something went wrong. Please try again later.' });
}

const NOT_CONFIGURED = { message: 'Payments are not configured yet.' };

// POST /orders/:id/pay  → start a payment for one of MY pending orders
async function payOrder(req, res) {
  try {
    if (!isConfigured()) {
      return res.status(503).json(NOT_CONFIGURED);
    }

    const orderId = parseId(req.params.id);
    if (orderId === null) {
      return res.status(400).json({ message: 'Order id must be a positive whole number.' });
    }

    // The ownership rule again: only MY orders.
    const orderResult = await pool.query(
      'SELECT id, status, total_cents FROM orders WHERE id = $1 AND user_id = $2',
      [orderId, req.user.id]
    );
    const order = orderResult.rows[0];

    if (!order) {
      return res.status(404).json({ message: 'Order not found.' });
    }
    if (order.status !== 'pending') {
      return res
        .status(409)
        .json({ message: `This order is ${order.status}, so it cannot be paid.` });
    }
    if (order.total_cents <= 0) {
      return res.status(400).json({ message: 'This order has nothing to pay.' });
    }

    // A unique tracking number for this attempt, for example order-2-9f86d081884c7d65
    const reference = `order-${order.id}-${crypto.randomBytes(8).toString('hex')}`;

    // Save our record FIRST. If the customer pays but our save had failed,
    // we would have money and no record of it.
    await pool.query(
      `INSERT INTO payments (order_id, reference, amount_cents)
       VALUES ($1, $2, $3)`,
      [order.id, reference, order.total_cents]
    );

    let transaction;
    try {
      transaction = await initializeTransaction({
        email: req.user.email,
        amountCents: order.total_cents,
        reference,
        callbackUrl: process.env.PAYSTACK_CALLBACK_URL,
      });
    } catch (error) {
      console.error('Paystack initialize error:', error.message);
      await pool.query(
        `UPDATE payments SET status = 'failed', updated_at = NOW()
         WHERE reference = $1`,
        [reference]
      );
      return res.status(502).json({
        message: 'Could not reach the payment provider. Please try again.',
      });
    }

    return res.status(201).json({
      message:
        'Payment started. Open authorization_url to pay, then check it with GET /payments/verify/:reference.',
      data: {
        order_id: order.id,
        reference,
        amount_cents: order.total_cents,
        authorization_url: transaction.authorization_url,
      },
    });
  } catch (error) {
    return serverError(res, 'Pay order error', error);
  }
}

const MESSAGES = {
  paid: 'Payment confirmed. Your order is now paid.',
  already_processed: 'This payment was already processed.',
  failed: 'The payment failed. You can start a new payment with POST /orders/:id/pay.',
  not_completed:
    'The payment is not complete yet. Finish paying on the checkout page, then check again.',
  amount_mismatch:
    'Your payment was received but could not be applied to the order. It has been flagged for review or a refund.',
  order_not_pending:
    'Your payment was received but the order could not be marked as paid. It has been flagged for review or a refund.',
};

// GET /payments/verify/:reference  → "did my payment go through?"
async function verifyPayment(req, res) {
  try {
    if (!isConfigured()) {
      return res.status(503).json(NOT_CONFIGURED);
    }

    const { reference } = req.params;
    if (!REFERENCE_PATTERN.test(reference)) {
      return res.status(400).json({ message: 'That payment reference is not valid.' });
    }

    // Only the owner of the order may check its payment.
    const found = await pool.query(
      `SELECT p.status AS payment_status, o.id AS order_id, o.status AS order_status
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE p.reference = $1 AND o.user_id = $2`,
      [reference, req.user.id]
    );
    const record = found.rows[0];

    if (!record) {
      return res.status(404).json({ message: 'Payment not found.' });
    }

    // Already settled? No need to bother Paystack again.
    if (record.payment_status === 'success') {
      return res.json({
        message: MESSAGES.already_processed,
        data: {
          reference,
          order_id: record.order_id,
          order_status: record.order_status,
          payment_status: record.payment_status,
        },
      });
    }

    // Ask Paystack what really happened. We never trust the browser.
    let transaction;
    try {
      transaction = await verifyTransaction(reference);
    } catch (error) {
      console.error('Paystack verify error:', error.message);
      return res.status(502).json({
        message: 'Could not reach the payment provider. Please try again.',
      });
    }

    const result = await settlePayment(reference, transaction);

    return res.json({
      message: MESSAGES[result.outcome] ?? 'Payment checked.',
      data: {
        reference,
        order_id: result.orderId,
        order_status: result.orderStatus,
        payment_status: result.paymentStatus,
        paystack_status: transaction.status,
      },
    });
  } catch (error) {
    return serverError(res, 'Verify payment error', error);
  }
}

module.exports = { payOrder, verifyPayment };