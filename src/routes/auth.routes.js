const express = require('express');
const { signup, login } = require('../controllers/auth.controller');
const { authenticate } = require('../middleware/auth');
const { loginLimiter, signupLimiter } = require('../middleware/rateLimit');

const router = express.Router();

// POST /auth/signup  → create a new account (limited: bots love this door)
router.post('/signup', signupLimiter, signup);

// POST /auth/login   → check the password and hand back a JWT (limited: password guessing)
router.post('/login', loginLimiter, login);

// GET /auth/me       → "Who am I?" (needs a valid wristband)
router.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

module.exports = router;