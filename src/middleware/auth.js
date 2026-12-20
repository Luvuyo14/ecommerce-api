const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { sendError } = require('../utils/errors');

// The bouncer: checks the wristband (JWT) on every protected request.
async function authenticate(req, res, next) {
  try {
    // 1. Find the wristband. It must arrive as:  Authorization: Bearer <token>
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');

    if (scheme !== 'Bearer' || !token) {
      return sendError(res, 'AUTH_REQUIRED', 'Please log in first.');
    }

    // 2. Check the stamp and the expiry date.
    //    "algorithms" says: only accept the stamp type WE use (HS256),
    //    so nobody can sneak in a token with a different or missing stamp.
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ['HS256'],
      });
    } catch (error) {
      return error.name === 'TokenExpiredError'
        ? sendError(res, 'TOKEN_EXPIRED', 'Your session has expired. Please log in again.')
        : sendError(res, 'INVALID_TOKEN', 'Invalid token.');
    }

    // 3. The wristband says who it belongs to (sub = user id)
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId)) {
      return sendError(res, 'INVALID_TOKEN', 'Invalid token.');
    }

    // 4. Look the person up in the guest book.
    //    This way a deleted user, or a changed role, counts straight away
    //    instead of waiting for the old wristband to expire.
    const result = await pool.query(
      'SELECT id, email, role FROM users WHERE id = $1',
      [userId]
    );
    const user = result.rows[0];

    if (!user) {
      return sendError(res, 'ACCOUNT_NOT_FOUND', 'This account no longer exists.');
    }

    // 5. Attach the person to the request, so later code knows who is asking.
    req.user = user;
    next(); // "You may pass."
  } catch (error) {
    console.error('Auth error:', error.message);
    return sendError(res, 'INTERNAL_ERROR', 'Something went wrong. Please try again later.');
  }
}

// The VIP bouncer: must run AFTER authenticate.
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return sendError(res, 'ADMIN_ONLY', 'Admins only.');
  }
  next();
}

module.exports = { authenticate, requireAdmin };