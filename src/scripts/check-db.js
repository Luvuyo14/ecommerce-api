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

// The most common mistakes, checked one by one
if (url.startsWith('psql')) {
  console.log('The text starts with the word "psql". Copy only the part that starts with postgresql://');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.log('The text must start with postgresql:// but it starts with something else.');
  console.log('Check for a leading space or a quote mark.');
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