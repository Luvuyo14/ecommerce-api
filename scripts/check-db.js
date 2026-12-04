// Usage (PowerShell), from the project folder:
//   $env:DATABASE_URL = 'postgresql://...'
//   node scripts/check-db.js
//
// It checks that DATABASE_URL looks right and that the database answers.
// It NEVER prints the connection string, because that contains a password.
const { Client } = require('pg');

const url = process.env.DATABASE_URL;

if (!url) {
  console.log('DATABASE_URL is not set in this terminal.');
  console.log("Set it first:  $env:DATABASE_URL = 'postgresql://...'");
  process.exit(1);
}

// Work out what is wrong with the start of the text, without showing it
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.log('The text does not start with postgresql:// so it cannot be used as it is.');

  if (/^\s/.test(url)) {
    console.log('It starts with a space. Remove it.');
  } else if (/^['"]/.test(url)) {
    console.log('It starts with a quote mark. The quote marks must not be part of the value.');
  } else if (/^psql/i.test(url)) {
    console.log('It starts with the word "psql". Copy only the part that starts with postgresql://');
  } else if (/^DATABASE_URL\s*=/i.test(url)) {
    console.log('It starts with "DATABASE_URL=". That is the .env format. Use only the address after it.');
  }

  const position = url.search(/postgres(ql)?:\/\//);
  if (position > 0) {
    console.log(`A postgresql:// address does start later, after ${position} extra character(s). Remove them.`);
  } else {
    console.log('No postgresql:// address was found anywhere in the text.');
  }

  console.log('Tip: in Neon, use the "Connection string" tab with "Show password" on.');
  process.exit(1);
}

if (/['"\s]$/.test(url)) {
  console.log('The text ends with a quote mark or a space. Remove it.');
  process.exit(1);
}

(async () => {
  try {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 15000 });
    await client.connect();
    console.log('Connected to the database. The connection string is good.');

    const tables = await client.query(
      "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'"
    );
    console.log(`Tables in the database: ${tables.rows[0].n}`);

    try {
      const products = await client.query('SELECT COUNT(*)::int AS n FROM products');
      console.log(`Products in the database: ${products.rows[0].n}`);
    } catch {
      console.log('The products table does not exist yet. Load db/schema.sql next.');
    }

    await client.end();
  } catch (error) {
    // Only the error code or message is shown, never the connection string
    console.log('Could not connect:', error.code || error.message || error);
    process.exit(1);
  }
})();