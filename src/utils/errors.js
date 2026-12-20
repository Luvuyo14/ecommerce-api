// One list of every error the API can answer with.
// A "code" is a stable name for a problem, for programs (like the frontend) to rely on.
// The "message" is a sentence for people and may be reworded at any time.
// A code must never change once the frontend uses it.
//
// Each code has ONE status, so a code can never be sent with the wrong one.
const ERROR_CODES = {
  // general (used when nothing more specific applies)
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNPROCESSABLE: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_ERROR: 500,
  BAD_GATEWAY: 502,
  SERVICE_UNAVAILABLE: 503,

  // the request itself
  INVALID_JSON: 400,
  BODY_TOO_LARGE: 413,
  ROUTE_NOT_FOUND: 404,

  // accounts and login
  INVALID_EMAIL: 400,
  PASSWORD_TOO_SHORT: 400,
  PASSWORD_TOO_LONG: 400,
  EMAIL_TAKEN: 409,
  MISSING_CREDENTIALS: 400,
  INVALID_CREDENTIALS: 401,

  // tokens and permissions
  AUTH_REQUIRED: 401,
  TOKEN_EXPIRED: 401,
  INVALID_TOKEN: 401,
  ACCOUNT_NOT_FOUND: 401,
  ADMIN_ONLY: 403,
};

// The general code for a status, for answers that do not name a more specific one.
const GENERAL_CODE_BY_STATUS = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'UNPROCESSABLE',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  502: 'BAD_GATEWAY',
  503: 'SERVICE_UNAVAILABLE',
};

function defaultCodeFor(status) {
  return GENERAL_CODE_BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
}

// Sends an error answer: { code, message, ...extra }.
// The status comes from the list above, so it always matches the code.
// "extra" may hold "field" (the input the problem belongs to) or "problems" (a list).
function sendError(res, code, message, extra = {}) {
  if (!Object.hasOwn(ERROR_CODES, code)) {
    // A typo in a code must never be silent while we are building the API.
    if (process.env.NODE_ENV !== 'production') {
      throw new Error(`Unknown error code: ${code}`);
    }
    console.error(`Unknown error code: ${code}`);
    return res.status(500).json({ code: 'INTERNAL_ERROR', message });
  }

  return res.status(ERROR_CODES[code]).json({ code, message, ...extra });
}

module.exports = { ERROR_CODES, sendError, defaultCodeFor };