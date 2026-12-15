const crypto = require('crypto');
const {
  claimKey,
  findKey,
  completeKey,
  releaseKey,
  deleteAbandoned,
} = require('../services/idempotency');

// 8 to 100 letters, digits, dashes or underscores. A UUID fits.
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

const WAIT_MS = 10_000; // how long a repeat waits for the first request to finish
const POLL_MS = 150; // how often it looks

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// A short fingerprint of WHAT was asked: the method, the address and the body.
// Two requests with the same key must have the same fingerprint.
function fingerprintOf(req) {
  const path = req.originalUrl.split('?')[0];
  const body = JSON.stringify(req.body ?? {});
  return crypto.createHash('sha256').update(`${req.method} ${path}\n${body}`).digest('hex');
}

// Waits (up to WAIT_MS) for the first request to finish.
// Gives back: the finished record, or null if the key was released meanwhile,
// or the unfinished record if time ran out.
async function waitForAnswer(userId, key) {
  const end = Date.now() + WAIT_MS;

  while (Date.now() < end) {
    await sleep(POLL_MS);
    const row = await findKey(userId, key);
    if (!row || row.status === 'completed') return row;
  }

  return findKey(userId, key);
}

// From now on, whatever this request answers is saved BEFORE it is sent.
//  - Answers below 500 (success, and mistakes like "cart is empty") are saved and replayed.
//  - Server errors (500 and up) are NOT saved, so a retry runs the work again.
function remember(res, userId, key) {
  const originalJson = res.json.bind(res);

  res.json = (body) => {
    const status = res.statusCode;
    const save = status >= 500 ? releaseKey(userId, key) : completeKey(userId, key, status, body);

    save
      .catch((error) =>
        console.error('Could not save the idempotency record:', error.message || error.code || error)
      )
      .finally(() => originalJson(body));

    return res;
  };
}

// Sends the saved answer again, marked as a replay.
function replay(res, saved) {
  res.set('Idempotent-Replayed', 'true');
  return res.status(saved.response_status).json(saved.response_body);
}

// Put this AFTER "authenticate" on a route that creates something.
// Without an Idempotency-Key header the request is handled exactly as before.
async function idempotent(req, res, next) {
  try {
    const key = req.get('Idempotency-Key');
    if (key === undefined) return next();

    if (!req.user) throw new Error('idempotent must run after authenticate');

    if (!KEY_PATTERN.test(key)) {
      return res.status(400).json({
        message:
          'The Idempotency-Key must be 8 to 100 letters, digits, dashes or underscores. A UUID works well.',
      });
    }

    const userId = req.user.id;
    const path = req.originalUrl.split('?')[0];
    const fingerprint = fingerprintOf(req);

    // A few tries, because the record can disappear between "taken" and "let me look at it".
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // 1. Nobody has used this key: it is ours. Do the work, and remember the answer.
      if (await claimKey(userId, key, req.method, path, fingerprint)) {
        remember(res, userId, key);
        return next();
      }

      // 2. Somebody has. Look at what they did.
      let saved = await findKey(userId, key);
      if (!saved) continue; // released a moment ago: try to claim it again

      // An unfinished request that is far too old was probably lost: forget it and start over.
      if (saved.status === 'in_progress' && (await deleteAbandoned(userId, key))) continue;

      // The same key must mean the same request.
      if (saved.request_hash !== fingerprint) {
        return res.status(422).json({
          message: 'This Idempotency-Key was already used for a different request. Use a new key.',
        });
      }

      // The first request is still running: wait for it, then give the same answer.
      if (saved.status === 'in_progress') {
        saved = await waitForAnswer(userId, key);
        if (!saved) continue; // the first attempt failed and was released: take over

        if (saved.status === 'in_progress') {
          res.set('Retry-After', '2');
          return res.status(409).json({
            message:
              'A request with this Idempotency-Key is still being processed. Please try again in a moment.',
          });
        }
      }

      // 3. Finished before: send the same answer again, and do NOT repeat the work.
      return replay(res, saved);
    }

    res.set('Retry-After', '2');
    return res.status(409).json({
      message: 'This Idempotency-Key is busy. Please try again in a moment.',
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { idempotent };