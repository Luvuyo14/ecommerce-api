const express = require('express');
const { authenticate } = require('../middleware/auth');
const { idempotent } = require('../middleware/idempotency');
const {
  listOrders,
  getOrder,
  cancelOrder,
} = require('../controllers/orders.controller');
const { payOrder } = require('../controllers/payments.controller');

const router = express.Router();

// Every order door needs a valid wristband.
router.use(authenticate);

router.get('/', listOrders); // my order history
router.get('/:id', getOrder); // one of my orders

// Starting a payment creates something, so it is protected by an idempotency key
// (when the caller sends one).
router.post('/:id/pay', idempotent, payOrder);

router.post('/:id/cancel', cancelOrder); // cancel a pending order

module.exports = router;