const { expireStaleOrders, BATCH_SIZE } = require('../services/expiry');
const { deleteOldKeys } = require('../services/idempotency');

const INTERVAL_MS = 60 * 1000; // once a minute

// Starts the background job. Gives back a function that stops it.
function startExpiryJob() {
  let running = false;

  async function sweep() {
    if (running) return; // the last sweep is still busy
    running = true;

    try {
      let total = 0;
      let count;

      // A full batch means there may be more waiting, so go again straight away.
      do {
        count = await expireStaleOrders();
        total += count;
      } while (count === BATCH_SIZE);

      if (total > 0) {
        console.log(`Expired ${total} unpaid order(s) and returned their stock.`);
      }

      // Idempotency keys are only remembered for 24 hours
      const removed = await deleteOldKeys();
      if (removed > 0) {
        console.log(`Removed ${removed} old idempotency record(s).`);
      }
    } catch (error) {
      console.error('Expiry job error:', error.message || error.code || error);
    } finally {
      running = false;
    }
  }

  sweep(); // once now, so a server that has just woken up catches up at once

  const timer = setInterval(sweep, INTERVAL_MS);
  timer.unref(); // do not keep the program alive just for this timer

  return () => clearInterval(timer);
}

module.exports = { startExpiryJob };