const { Pool, types } = require('pg');

// PostgreSQL sends BIGINT numbers (type 20) as text, like "59997".
// Our amounts are far below JavaScript's safe limit (about 9 quadrillion),
// so we turn them into normal numbers.
types.setTypeParser(20, (value) => Number(value));

// On a hosting service the database provider gives us ONE connection string
// (DATABASE_URL). On your own computer we keep using the separate settings.
const poolSettings = process.env.DATABASE_URL
  ? { connectionString: process.env.DATABASE_URL }
  : {
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    };

// A Pool keeps a few phone lines to the database open,
// so we don't have to redial every time.
const pool = new Pool({
  ...poolSettings,
  connectionTimeoutMillis: 10000, // give up after 10 seconds instead of waiting forever
});

// A hosted database can hang up on idle connections (for example when it goes to sleep).
// Without this handler, that would crash the whole server.
pool.on('error', (error) => {
  console.error('Database connection error (idle client):', error.message);
});

module.exports = pool;