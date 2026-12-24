const { ERROR_CODES } = require('../src/utils/errors');

// A description of the whole API in the OpenAPI 3.0 format.
// Swagger UI reads this and draws the interactive /docs page.
// Amounts are always in cents (the smallest unit): 24999 means 249.99.

// ---------- small builders, so we do not repeat ourselves ----------

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const param = (name) => ({ $ref: `#/components/parameters/${name}` });

const jsonContent = (schema, example) => ({
  'application/json': { schema, ...(example ? { example } : {}) },
});
const jsonBody = (schema, example) => ({
  required: true,
  content: jsonContent(schema, example),
});
const answer = (description, schema) => ({ description, content: jsonContent(schema) });

const text = { type: 'string' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const date = { type: 'string', format: 'date-time' };

const object = (properties, required) => ({
  type: 'object',
  properties,
  ...(required ? { required } : {}),
});
const list = (item) =>
  object({ data: { type: 'array', items: ref(item) }, pagination: ref('Pagination') });
const one = (item) => object({ data: ref(item) });
const withMessage = (properties) => object({ message: text, ...properties });

const orderStatus = { type: 'string', enum: ['pending', 'paid', 'failed', 'cancelled'] };
const paymentStatus = {
  type: 'string',
  enum: ['initiated', 'success', 'failed', 'needs_refund'],
};

const query = (name, schema, description) => ({
  name,
  in: 'query',
  required: false,
  schema,
  description,
});

const cartAnswer = (description) =>
  answer(description, withMessage({ data: ref('Cart') }));
const orderAnswer = (description) =>
  answer(description, withMessage({ data: ref('Order') }));

// The standard "something went wrong" answers every door can give
const FAILURE_NAMES = {
  400: 'BadRequest',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'NotFound',
  409: 'Conflict',
  422: 'Unprocessable',
  429: 'TooManyRequests',
  500: 'ServerError',
};

// Builds one door's description.
// access: "public" (no login), "user" (any logged-in person) or "admin" (admins only)
function operation({
  tag,
  summary,
  description,
  access = 'public',
  parameters,
  requestBody,
  success,
  errors = [],
}) {
  const codes = new Set([...errors, 429, 500]);
  if (access !== 'public') codes.add(401);
  if (access === 'admin') codes.add(403);

  const failures = {};
  for (const code of [...codes].sort((a, b) => a - b)) {
    failures[code] = { $ref: `#/components/responses/${FAILURE_NAMES[code]}` };
  }

  return {
    tags: [tag],
    summary,
    ...(description ? { description } : {}),
    ...(access !== 'public' ? { security: [{ bearerAuth: [] }] } : {}),
    ...(parameters ? { parameters } : {}),
    ...(requestBody ? { requestBody } : {}),
    responses: { ...success, ...failures },
  };
}

// ---------- the doors ----------

const paged = [param('Page'), param('Limit')];

const paths = {
  '/health': {
    get: operation({
      tag: 'Health',
      summary: 'Is the server alive, and can it reach the database?',
      success: {
        200: answer('Alive', object({ status: text, message: text, databaseTime: date })),
      },
    }),
  },

  // ----- Auth -----
  '/auth/signup': {
    post: operation({
      tag: 'Auth',
      summary: 'Create an account',
      description:
        'Every new account is a customer. A role sent in the request is ignored. ' +
        'Limited to 10 signups per hour from one address.',
      requestBody: jsonBody(ref('Credentials'), {
        email: 'sam@example.com',
        password: 'mypassword123',
      }),
      success: {
        201: answer(
          'Account created',
          withMessage({ user: object({ id: int, email: text, role: text, created_at: date }) })
        ),
      },
      errors: [400, 409],
    }),
  },
  '/auth/login': {
    post: operation({
      tag: 'Auth',
      summary: 'Log in and receive a token (JWT)',
      description:
        'Send the token on every protected request as "Authorization: Bearer TOKEN". ' +
        'Only FAILED attempts count towards the limit of 10 per 15 minutes.',
      requestBody: jsonBody(ref('Credentials'), {
        email: 'sam@example.com',
        password: 'mypassword123',
      }),
      success: {
        200: answer(
          'Logged in',
          withMessage({
            token: text,
            user: object({ id: int, email: text, role: text }),
          })
        ),
      },
      errors: [400, 401],
    }),
  },
  '/auth/me': {
    get: operation({
      tag: 'Auth',
      summary: 'Who am I?',
      access: 'user',
      success: {
        200: answer('The logged-in user', object({ user: object({ id: int, email: text, role: text }) })),
      },
    }),
  },

  // ----- Products (public) -----
  '/products': {
    get: operation({
      tag: 'Products',
      summary: 'Browse and search products',
      description: 'Only active products are shown. Search looks in the name and the description.',
      parameters: [
        query('search', text, 'Words to look for, ignoring capital letters'),
        ...paged,
      ],
      success: { 200: answer('A page of products', list('Product')) },
    }),
  },
  '/products/{id}': {
    get: operation({
      tag: 'Products',
      summary: 'View one product',
      parameters: [param('Id')],
      success: { 200: answer('The product', one('Product')) },
      errors: [400, 404],
    }),
  },

  // ----- Cart -----
  '/cart': {
    get: operation({
      tag: 'Cart',
      summary: 'See my cart',
      access: 'user',
      success: { 200: answer('My cart', object({ data: ref('Cart') })) },
    }),
    delete: operation({
      tag: 'Cart',
      summary: 'Empty my cart',
      access: 'user',
      success: { 200: cartAnswer('The cart, now empty') },
    }),
  },
  '/cart/items': {
    post: operation({
      tag: 'Cart',
      summary: 'Add a product to my cart',
      description:
        'Adding a product that is already in the cart raises its quantity. ' +
        'The total quantity can never be more than the stock, or more than 99.',
      access: 'user',
      requestBody: jsonBody(
        object({ product_id: int, quantity: { ...int, minimum: 1, maximum: 99, default: 1 } }, [
          'product_id',
        ]),
        { product_id: 1, quantity: 2 }
      ),
      success: { 200: cartAnswer('The updated cart') },
      errors: [400, 404, 409],
    }),
  },
  '/cart/items/{productId}': {
    patch: operation({
      tag: 'Cart',
      summary: 'Set the quantity of one product in my cart',
      access: 'user',
      parameters: [param('ProductId')],
      requestBody: jsonBody(object({ quantity: { ...int, minimum: 1, maximum: 99 } }, ['quantity']), {
        quantity: 5,
      }),
      success: { 200: cartAnswer('The updated cart') },
      errors: [400, 404, 409],
    }),
    delete: operation({
      tag: 'Cart',
      summary: 'Remove one product from my cart',
      access: 'user',
      parameters: [param('ProductId')],
      success: { 200: cartAnswer('The updated cart') },
      errors: [400, 404],
    }),
  },

  // ----- Checkout and orders -----
  '/checkout': {
    post: operation({
      tag: 'Orders',
      summary: 'Turn my cart into an order',
      description:
        'Runs as one all-or-nothing step: prices are frozen, stock is taken off the shelf and ' +
        'the cart is emptied. The new order is "pending" until it is paid, and is cancelled ' +
        'automatically if it is still unpaid after the expiry time. ' +
        'If some items cannot be bought, nothing changes and the problems are listed. ' +
        'Send an Idempotency-Key so that repeating the request cannot create a second order.',
      access: 'user',
      parameters: [param('IdempotencyKey')],
      success: {
        201: orderAnswer('The new pending order'),
        409: answer(
          'Some items in the cart cannot be bought right now (or the Idempotency-Key is still being processed)',
          withMessage({ problems: { type: 'array', items: text } })
        ),
      },
      errors: [400, 422],
    }),
  },
  '/orders': {
    get: operation({
      tag: 'Orders',
      summary: 'My order history, newest first',
      access: 'user',
      parameters: paged,
      success: { 200: answer('A page of my orders', list('OrderSummary')) },
    }),
  },
  '/orders/{id}': {
    get: operation({
      tag: 'Orders',
      summary: 'One of my orders, with its items',
      description: 'Somebody else\'s order gives the same 404 as an order that does not exist.',
      access: 'user',
      parameters: [param('Id')],
      success: { 200: answer('The order', one('Order')) },
      errors: [400, 404],
    }),
  },
  '/orders/{id}/cancel': {
    post: operation({
      tag: 'Orders',
      summary: 'Cancel my pending order',
      description: 'Only pending orders can be cancelled. The stock goes back on the shelf.',
      access: 'user',
      parameters: [param('Id')],
      success: { 200: orderAnswer('The cancelled order') },
      errors: [400, 404, 409],
    }),
  },
  '/orders/{id}/pay': {
    post: operation({
      tag: 'Payments',
      summary: 'Start paying for my pending order',
      description:
        'Returns a Paystack checkout link. Open it to pay, then check the result with ' +
        'GET /payments/verify/{reference}. ' +
        'Send an Idempotency-Key so that repeating the request cannot start a second payment.',
      access: 'user',
      parameters: [param('Id'), param('IdempotencyKey')],
      success: {
        201: answer(
          'Payment started',
          withMessage({
            data: object({
              order_id: int,
              reference: text,
              amount_cents: int,
              authorization_url: text,
            }),
          })
        ),
        502: answer('Paystack could not be reached', object({ message: text })),
        503: answer('Payments are not configured on this server', object({ message: text })),
      },
      errors: [400, 404, 409, 422],
    }),
  },
  '/payments/verify/{reference}': {
    get: operation({
      tag: 'Payments',
      summary: 'Did my payment go through?',
      description:
        'Asks Paystack directly and then updates the order. Safe to call again and again.',
      access: 'user',
      parameters: [param('Reference')],
      success: {
        200: answer(
          'The payment was checked',
          withMessage({
            data: object({
              reference: text,
              order_id: int,
              order_status: orderStatus,
              payment_status: paymentStatus,
              paystack_status: text,
            }),
          })
        ),
        502: answer('Paystack could not be reached', object({ message: text })),
        503: answer('Payments are not configured on this server', object({ message: text })),
      },
      errors: [400, 404],
    }),
  },
  '/webhooks/paystack': {
    post: operation({
      tag: 'Payments',
      summary: 'Paystack calls this door (not you)',
      description:
        'Paystack sends payment events here, signed with HMAC-SHA512 in the x-paystack-signature ' +
        'header. Messages with a missing or wrong signature get 401. ' +
        '"Try it out" will always fail here, because only Paystack can sign correctly.',
      parameters: [
        {
          name: 'x-paystack-signature',
          in: 'header',
          required: true,
          schema: text,
          description: 'HMAC-SHA512 of the raw body, made with the Paystack secret key',
        },
      ],
      requestBody: jsonBody(
        object({ event: text, data: object({ reference: text }) }),
        { event: 'charge.success', data: { reference: 'order-1-9f86d081884c7d65' } }
      ),
      success: {
        200: answer('Received', object({ received: bool })),
        503: answer('Payments are not configured on this server', object({ message: text })),
      },
      errors: [400],
    }),
  },

  // ----- Admin: products -----
  '/admin/ping': {
    get: operation({
      tag: 'Admin: reports',
      summary: 'A test door for admins',
      access: 'admin',
      success: { 200: answer('Welcome', object({ message: text })) },
    }),
  },
  '/admin/products': {
    get: operation({
      tag: 'Admin: products',
      summary: 'Every product, including hidden ones',
      access: 'admin',
      parameters: paged,
      success: { 200: answer('A page of products', list('AdminProduct')) },
    }),
    post: operation({
      tag: 'Admin: products',
      summary: 'Add a product',
      description: 'Prices are whole numbers in cents. 24999 means 249.99.',
      access: 'admin',
      requestBody: jsonBody(
        object(
          {
            name: text,
            description: text,
            price_cents: { ...int, minimum: 0 },
            stock: { ...int, minimum: 0, default: 0 },
            is_active: { ...bool, default: true },
          },
          ['name', 'price_cents']
        ),
        { name: 'Gaming Mouse Pad', description: 'Large desk mat', price_cents: 14999, stock: 30 }
      ),
      success: { 201: answer('Product created', withMessage({ data: ref('AdminProduct') })) },
      errors: [400],
    }),
  },
  '/admin/products/{id}': {
    patch: operation({
      tag: 'Admin: products',
      summary: 'Change a product',
      description:
        'Send only the fields you want to change. Stock has its own door, ' +
        'because changes to stock need extra care.',
      access: 'admin',
      parameters: [param('Id')],
      requestBody: jsonBody(
        object({
          name: text,
          description: text,
          price_cents: { ...int, minimum: 0 },
          is_active: bool,
        }),
        { price_cents: 12999 }
      ),
      success: { 200: answer('Product updated', withMessage({ data: ref('AdminProduct') })) },
      errors: [400, 404],
    }),
    delete: operation({
      tag: 'Admin: products',
      summary: 'Hide a product from the shop',
      description:
        'This does not erase the product: old orders still refer to it. ' +
        'Bring it back with PATCH and {"is_active": true}.',
      access: 'admin',
      parameters: [param('Id')],
      success: { 200: answer('Product hidden', withMessage({ data: ref('AdminProduct') })) },
      errors: [400, 404],
    }),
  },
  '/admin/products/{id}/stock': {
    patch: operation({
      tag: 'Admin: products',
      summary: 'Set or adjust the stock of a product',
      description:
        'Send exactly one of: "stock" (set an exact number) or "change" (add or remove, ' +
        'for example -5). A change that would take the stock below 0 gets 409.',
      access: 'admin',
      parameters: [param('Id')],
      requestBody: jsonBody(object({ stock: int, change: int }), { change: -5 }),
      success: { 200: answer('Stock updated', withMessage({ data: ref('AdminProduct') })) },
      errors: [400, 404, 409],
    }),
  },

  // ----- Admin: orders and payments -----
  '/admin/orders': {
    get: operation({
      tag: 'Admin: orders',
      summary: 'Every customer\'s orders',
      access: 'admin',
      parameters: [query('status', orderStatus, 'Only show orders with this status'), ...paged],
      success: { 200: answer('A page of orders', list('AdminOrderSummary')) },
      errors: [400],
    }),
  },
  '/admin/orders/{id}': {
    get: operation({
      tag: 'Admin: orders',
      summary: 'Any order, with its items, customer and payments',
      access: 'admin',
      parameters: [param('Id')],
      success: { 200: answer('The order', one('AdminOrder')) },
      errors: [400, 404],
    }),
  },
  '/admin/payments': {
    get: operation({
      tag: 'Admin: orders',
      summary: 'Every payment attempt',
      description: 'Use status=needs_refund to find money that must go back to a customer.',
      access: 'admin',
      parameters: [query('status', paymentStatus, 'Only show payments with this status'), ...paged],
      success: { 200: answer('A page of payments', list('AdminPayment')) },
      errors: [400],
    }),
  },

  // ----- Admin: reports -----
  '/admin/inventory/low-stock': {
    get: operation({
      tag: 'Admin: reports',
      summary: 'Active products that are running out',
      access: 'admin',
      parameters: [
        query(
          'threshold',
          { ...int, minimum: 0, default: 5 },
          'Show products with this much stock or less'
        ),
        ...paged,
      ],
      success: {
        200: answer(
          'Products running out, emptiest first',
          object({
            threshold: int,
            data: { type: 'array', items: ref('LowStockProduct') },
            pagination: ref('Pagination'),
          })
        ),
      },
      errors: [400],
    }),
  },
  '/admin/stats': {
    get: operation({
      tag: 'Admin: reports',
      summary: 'Dashboard numbers: orders, revenue, users, products',
      access: 'admin',
      success: { 200: answer('The summary', one('Stats')) },
    }),
  },
  '/admin/users': {
    get: operation({
      tag: 'Admin: reports',
      summary: 'Everyone who signed up, with how much they have paid',
      access: 'admin',
      parameters: paged,
      success: { 200: answer('A page of users', list('AdminUser')) },
    }),
  },
};

// ---------- reusable pieces ----------

const failureAnswer = (description) => ({
  description,
  content: jsonContent(ref('Error')),
});

const countAndTotal = object({ count: int, total_cents: int });

const components = {
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'Log in with POST /auth/login and paste the token here (without the word Bearer).',
    },
  },

  parameters: {
    Id: {
      name: 'id',
      in: 'path',
      required: true,
      schema: { ...int, minimum: 1 },
      description: 'The id number',
    },
    ProductId: {
      name: 'productId',
      in: 'path',
      required: true,
      schema: { ...int, minimum: 1 },
      description: 'The id number of the product',
    },
    Reference: {
      name: 'reference',
      in: 'path',
      required: true,
      schema: text,
      description: 'The payment reference, for example order-1-9f86d081884c7d65',
    },
    Page: {
      name: 'page',
      in: 'query',
      required: false,
      schema: { ...int, minimum: 1, default: 1 },
      description: 'Which page to show',
    },
    Limit: {
      name: 'limit',
      in: 'query',
      required: false,
      schema: { ...int, minimum: 1, maximum: 50, default: 10 },
      description: 'How many items per page (never more than 50)',
    },
    IdempotencyKey: {
      name: 'Idempotency-Key',
      in: 'header',
      required: false,
      schema: { type: 'string', minLength: 8, maxLength: 100, pattern: '^[A-Za-z0-9_-]+$' },
      description:
        'Optional but recommended. A random value (a UUID works well) chosen for ONE intention. ' +
        'Repeating the request with the same key gives back the same answer and does not repeat the work. ' +
        'Keys belong to your account and are remembered for 24 hours. ' +
        'The same key with a different request gets 422.',
    },
  },

  responses: {
    BadRequest: failureAnswer('The request is not valid. The message says what to fix.'),
    Unauthorized: failureAnswer('Not logged in, or the token is missing, invalid or expired.'),
    Forbidden: failureAnswer('Logged in, but this door is for admins only.'),
    NotFound: failureAnswer('That does not exist (or it is not yours).'),
    Conflict: failureAnswer('The request is fine, but it would break a rule, for example stock.'),
    Unprocessable: failureAnswer(
      'The request was understood but cannot be done, for example an Idempotency-Key that was already used for a different request.'
    ),
    TooManyRequests: failureAnswer('Too many requests from this address. Wait and try again.'),
    ServerError: failureAnswer('Something went wrong on our side.'),
  },

  schemas: {
    Message: object({ message: text }),

    // Every error answer looks like this. The codes come from the same list the API uses.
    Error: object(
      {
        code: {
          type: 'string',
          enum: Object.keys(ERROR_CODES),
          description: 'A stable name for the problem, for programs to rely on. It never changes.',
        },
        message: { type: 'string', description: 'A sentence for people. It may be reworded at any time.' },
        field: {
          type: 'string',
          description: 'When the problem belongs to one input, its name (for example email).',
        },
        problems: {
          type: 'array',
          items: { type: 'string' },
          description: 'A list of problems, for example the cart items that cannot be bought.',
        },
      },
      ['code', 'message']
    ),

    Pagination: object({ page: int, limit: int, total: int, totalPages: int }),
    Credentials: object(
      { email: { type: 'string', format: 'email' }, password: { type: 'string', minLength: 8, maxLength: 72 } },
      ['email', 'password']
    ),

    Product: object({
      id: int,
      name: text,
      description: text,
      price_cents: int,
      stock: int,
    }),
    AdminProduct: object({
      id: int,
      name: text,
      description: text,
      price_cents: int,
      stock: int,
      is_active: bool,
      created_at: date,
      updated_at: date,
    }),
    LowStockProduct: object({ id: int, name: text, stock: int, price_cents: int }),

    CartItem: object({
      product_id: int,
      name: text,
      price_cents: int,
      quantity: int,
      line_total_cents: int,
      available: { ...bool, description: 'False if the product was hidden or there is less stock than the quantity' },
    }),
    Cart: object({
      items: { type: 'array', items: ref('CartItem') },
      item_count: int,
      total_cents: int,
      has_unavailable_items: bool,
    }),

    OrderItem: object({
      product_id: int,
      product_name: { ...text, description: 'The name at the moment of checkout' },
      unit_price_cents: { ...int, description: 'The price at the moment of checkout' },
      quantity: int,
      line_total_cents: int,
    }),
    Order: object({
      id: int,
      status: orderStatus,
      total_cents: int,
      cancel_reason: {
        type: 'string',
        enum: ['customer', 'expired'],
        nullable: true,
        description: 'Why a cancelled order was cancelled. Empty for other statuses.',
      },
      expires_at: {
        ...date,
        nullable: true,
        description: 'For a pending order: when it is cancelled if it is still unpaid. Empty otherwise.',
      },
      created_at: date,
      updated_at: date,
      items: { type: 'array', items: ref('OrderItem') },
    }),
    OrderSummary: object({ id: int, status: orderStatus, total_cents: int, created_at: date }),

    Payment: object({
      id: int,
      reference: text,
      amount_cents: int,
      status: paymentStatus,
      created_at: date,
      updated_at: date,
    }),
    AdminOrderSummary: object({
      id: int,
      status: orderStatus,
      total_cents: int,
      created_at: date,
      user_id: int,
      user_email: text,
      item_count: int,
    }),
    AdminOrder: object({
      id: int,
      status: orderStatus,
      total_cents: int,
      created_at: date,
      updated_at: date,
      user_id: int,
      user_email: text,
      items: { type: 'array', items: ref('OrderItem') },
      payments: { type: 'array', items: ref('Payment') },
    }),
    AdminPayment: object({
      id: int,
      order_id: int,
      reference: text,
      amount_cents: int,
      status: paymentStatus,
      created_at: date,
      updated_at: date,
      user_email: text,
    }),
    AdminUser: object({
      id: int,
      email: text,
      role: text,
      created_at: date,
      order_count: int,
      paid_total_cents: int,
    }),

    Stats: object({
      orders: object({
        by_status: object({
          pending: countAndTotal,
          paid: countAndTotal,
          failed: countAndTotal,
          cancelled: countAndTotal,
        }),
      }),
      revenue: object({ total_paid_cents: int, last_30_days_cents: int }),
      users: object({ customers: int, admins: int }),
      products: object({
        active: int,
        hidden: int,
        out_of_stock: int,
        low_stock: int,
        low_stock_threshold: int,
      }),
      payments: object({ needing_refund: int }),
    }),
  },
};

// ---------- the whole description ----------

module.exports = {
  openapi: '3.0.3',
  info: {
    title: 'E-Commerce API',
    version: '1.0.0',
    description: [
      'An e-commerce API with accounts, products, a shopping cart, checkout and Paystack payments.',
      '',
      '**How to try it:** call POST /auth/login, copy the token from the answer, click the',
      '**Authorize** button at the top of this page and paste the token. After that, the padlock',
      'doors work.',
      '',
      '**Amounts are in cents** (the smallest unit): 24999 means 249.99.',
      '',
      '**Errors** always look like `{ "code": "EMAIL_TAKEN", "message": "...", "field": "email" }`.',
      'Programs should rely on `code`, which never changes. `message` is for people and may be reworded.',
      '`field` names the input a problem belongs to, when there is one.',
    ].join('\n'),
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: [
    { name: 'Health', description: 'Is the server up?' },
    { name: 'Auth', description: 'Sign up, log in and see who you are' },
    { name: 'Products', description: 'Browse and search the shop (no login needed)' },
    { name: 'Cart', description: 'My shopping cart' },
    { name: 'Orders', description: 'Checkout and my orders' },
    { name: 'Payments', description: 'Paying with Paystack' },
    { name: 'Admin: products', description: 'Add, change, hide and restock products' },
    { name: 'Admin: orders', description: 'All orders and all payments' },
    { name: 'Admin: reports', description: 'Low stock, sales numbers and customers' },
  ],
  paths,
  components,
};