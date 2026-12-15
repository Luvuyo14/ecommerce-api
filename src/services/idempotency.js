const pool = require('../config/db');

const ABANDONED_AFTER_SECONDS = 60; // an unfinished request older than this is treated as lost
const KEEP_FOR_HOURS = 24; // how long a key is remembered

// Tries to take the key. Gives back true if it is ours (nobody used it before),
// false if somebody already has it. The database settles races: only one INSERT can win.
async function claimKey(userId, key, method, path, requestHash) {
  const result = await pool.query(
    `INSERT INTO idempotency_keys (user_id, idempotency_key, method, path, request_hash)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [userId, key, method, path, requestHash]
  );
  return result.rows.length === 1;
}

async function findKey(userId, key) {
  const result = await pool.query(
    `SELECT request_hash, status, response_status, response_body, created_at
     FROM idempotency_keys
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, key]
  );
  return result.rows[0] ?? null;
}

// Saves the answer under the key.
async function completeKey(userId, key, responseStatus, body) {
  await pool.query(
    `UPDATE idempotency_keys
     SET status = 'completed', response_status = $3, response_body = $4::jsonb, completed_at = NOW()
     WHERE user_id = $1 AND idempotency_key = $2`,
    [userId, key, responseStatus, JSON.stringify(body)]
  );
}

// Forgets the key, so the same request can be tried again from scratch.
async function releaseKey(userId, key) {
  await pool.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND idempotency_key = $2', [
    userId,
    key,
  ]);
}

// An unfinished request that is much too old (the server probably stopped in the middle of it).
// Our handlers are all-or-nothing, so starting it again is safe. Gives back true if one was removed.
async function deleteAbandoned(userId, key) {
  const result = await pool.query(
    `DELETE FROM idempotency_keys
     WHERE user_id = $1 AND idempotency_key = $2
       AND status = 'in_progress'
       AND created_at < NOW() - make_interval(secs => $3::int)`,
    [userId, key, ABANDONED_AFTER_SECONDS]
  );
  return result.rowCount > 0;
}

// Cleans up keys older than 24 hours. Gives back how many it removed.
async function deleteOldKeys() {
  const result = await pool.query(
    `DELETE FROM idempotency_keys
     WHERE created_at < NOW() - make_interval(hours => $1::int)`,
    [KEEP_FOR_HOURS]
  );
  return result.rowCount;
}

module.exports = {
  claimKey,
  findKey,
  completeKey,
  releaseKey,
  deleteAbandoned,
  deleteOldKeys,
};