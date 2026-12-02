const { rateLimit } = require('express-rate-limit');

const MINUTE = 60 * 1000;

// Makes a limiter (a request counter). Our own wrapper adds the settings we always want.
function createLimiter({
  message = 'Too many requests. Please try again later.',
  ...options
} = {}) {
  return rateLimit({
    standardHeaders: 'draft-8', // tell clients how many requests they have left
    legacyHeaders: false,       // skip the old X-RateLimit-* headers
    // The automated tests switch the limiters off with RATE_LIMIT_DISABLED=true,
    // otherwise they would block the tests themselves.
    skip: () => process.env.RATE_LIMIT_DISABLED === 'true',
    // The answer people see when they go over the limit
    handler: (req, res) => res.status(429).json({ message }),
    ...options, // anything passed in wins, which lets the tests override "skip"
  });
}

// Everything: 300 requests per 15 minutes from one address
const generalLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 300,
  message: 'Too many requests. Please slow down and try again later.',
});

// Login: 10 FAILED attempts per 15 minutes from one address.
// skipSuccessfulRequests means real customers logging in normally are never counted.
const loginLimiter = createLimiter({
  windowMs: 15 * MINUTE,
  limit: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed login attempts. Please try again in 15 minutes.',
});

// Signup: 10 new accounts per hour from one address (every attempt counts)
const signupLimiter = createLimiter({
  windowMs: 60 * MINUTE,
  limit: 10,
  message: 'Too many accounts created from this address. Please try again later.',
});

module.exports = { createLimiter, generalLimiter, loginLimiter, signupLimiter };