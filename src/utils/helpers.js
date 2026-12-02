const MAX_ID = 2147483647; // the biggest number PostgreSQL's SERIAL can hold
const MAX_PAGE = 1000000;  // stops silly page numbers from breaking the database

// Turns "2" into 2. If it's missing, not a number or below 1, use the fallback.
function parsePositiveInt(value, fallback) {
  const number = Number.parseInt(value, 10);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

// Turns the :id from the web address into a safe number, or null if it is not valid.
function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id >= 1 && id <= MAX_ID ? id : null;
}

// Reads ?page=2&limit=10 from the web address.
// Returns the page, the limit (capped) and the offset (how many rows to skip).
function getPagination(query, defaultLimit = 10, maxLimit = 50) {
  const page = Math.min(parsePositiveInt(query.page, 1), MAX_PAGE);
  const limit = Math.min(parsePositiveInt(query.limit, defaultLimit), maxLimit);
  return { page, limit, offset: (page - 1) * limit };
}

// The "page 2 of 5" summary we send back with every list.
function pageInfo(page, limit, total) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

// One tidy way to answer "something broke on our side".
function serverError(res, label, error) {
  console.error(`${label}:`, error.message);
  return res
    .status(500)
    .json({ message: 'Something went wrong. Please try again later.' });
}

module.exports = {
  MAX_ID,
  parsePositiveInt,
  parseId,
  getPagination,
  pageInfo,
  serverError,
};