const { defaultCodeFor } = require('../utils/errors');

// Makes sure EVERY error answer has a "code".
// If an answer with a status of 400 or more does not name one, it gets the general code for its status.
// Put it before the routes.
function errorShape(req, res, next) {
  const originalJson = res.json.bind(res);

  res.json = (body) => {
    const isError = res.statusCode >= 400;
    const isObject = body !== null && typeof body === 'object' && !Array.isArray(body);

    if (isError && isObject && body.code === undefined) {
      return originalJson({ code: defaultCodeFor(res.statusCode), ...body });
    }

    return originalJson(body);
  };

  next();
}

module.exports = { errorShape };