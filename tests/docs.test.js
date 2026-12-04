const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { app, request, closeDatabase } = require('./helpers');
const spec = require('../docs/openapi');

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// Finds every "$ref" (a pointer to a shared piece) anywhere in the spec
function collectRefs(node, found = []) {
  if (Array.isArray(node)) {
    node.forEach((item) => collectRefs(item, found));
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') found.push(value);
      else collectRefs(value, found);
    }
  }
  return found;
}

// "#/components/schemas/Product" becomes the object it points at (or undefined)
function resolve(reference) {
  return reference
    .replace(/^#\//, '')
    .split('/')
    .reduce((node, part) => node?.[part], spec);
}

// Every door in the spec, written like "GET /products/{id}"
const documented = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.filter((method) => item[method]).map((method) => `${method.toUpperCase()} ${path}`)
);

// The doors the API is supposed to have. If you add a door, add it here AND in the docs.
const expected = [
  'GET /health',
  'POST /auth/signup',
  'POST /auth/login',
  'GET /auth/me',
  'GET /products',
  'GET /products/{id}',
  'GET /cart',
  'DELETE /cart',
  'POST /cart/items',
  'PATCH /cart/items/{productId}',
  'DELETE /cart/items/{productId}',
  'POST /checkout',
  'GET /orders',
  'GET /orders/{id}',
  'POST /orders/{id}/cancel',
  'POST /orders/{id}/pay',
  'GET /payments/verify/{reference}',
  'POST /webhooks/paystack',
  'GET /admin/ping',
  'GET /admin/products',
  'POST /admin/products',
  'PATCH /admin/products/{id}',
  'DELETE /admin/products/{id}',
  'PATCH /admin/products/{id}/stock',
  'GET /admin/orders',
  'GET /admin/orders/{id}',
  'GET /admin/payments',
  'GET /admin/inventory/low-stock',
  'GET /admin/stats',
  'GET /admin/users',
];

describe('API documentation', () => {
  after(closeDatabase);

  it('serves the spec as JSON', async () => {
    const res = await request(app).get('/docs.json');
    assert.equal(res.status, 200);
    assert.equal(res.body.openapi, '3.0.3');
    assert.ok(res.body.paths['/auth/login']);
  });

  it('serves the Swagger page', async () => {
    const res = await request(app).get('/docs/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /html/);
  });

    it('sends visitors from the front page to the docs', async () => {
    const res = await request(app).get('/');
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/docs');
  });

  it('documents exactly the doors we expect', () => {
    assert.deepEqual([...documented].sort(), [...expected].sort());
  });

  it('every $ref points at something that exists', () => {
    for (const reference of collectRefs(spec)) {
      assert.ok(resolve(reference), `broken reference: ${reference}`);
    }
  });

  it('every door has a declared tag, a summary and responses', () => {
    const declaredTags = new Set(spec.tags.map((tag) => tag.name));

    for (const [path, item] of Object.entries(spec.paths)) {
      for (const method of METHODS.filter((name) => item[name])) {
        const operation = item[method];
        const label = `${method.toUpperCase()} ${path}`;

        assert.ok(operation.summary, `${label} has no summary`);
        assert.ok(operation.tags?.length > 0, `${label} has no tag`);
        for (const tag of operation.tags) {
          assert.ok(declaredTags.has(tag), `${label} uses an undeclared tag: ${tag}`);
        }
        assert.ok(Object.keys(operation.responses).length > 0, `${label} has no responses`);
      }
    }
  });

  it('every door with a {placeholder} in its path declares that parameter', () => {
    for (const [path, item] of Object.entries(spec.paths)) {
      const names = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);

      for (const method of METHODS.filter((name) => item[name])) {
        const declared = (item[method].parameters ?? [])
          .map((parameter) => (parameter.$ref ? resolve(parameter.$ref) : parameter))
          .filter((parameter) => parameter.in === 'path')
          .map((parameter) => parameter.name);

        for (const name of names) {
          assert.ok(
            declared.includes(name),
            `${method.toUpperCase()} ${path} does not declare the path parameter "${name}"`
          );
        }
      }
    }
  });
});