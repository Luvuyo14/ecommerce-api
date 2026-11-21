const express = require('express');
const { authenticate } = require('../middleware/auth');
const { verifyPayment } = require('../controllers/payments.controller');

const router = express.Router();

// Every payment door needs a valid wristband.
router.use(authenticate);

// GET /payments/verify/order-2-9f86d081884c7d65
router.get('/verify/:reference', verifyPayment);

module.exports = router;