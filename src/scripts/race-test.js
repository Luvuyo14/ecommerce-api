// Usage: node scripts/race-test.js <tokenOfPersonA> <tokenOfPersonB>
// Both people press "checkout" at the same moment.
const [tokenA, tokenB] = process.argv.slice(2);

if (!tokenA || !tokenB) {
  console.log('Usage: node scripts/race-test.js <tokenA> <tokenB>');
  process.exit(1);
}

async function checkout(token, label) {
  const response = await fetch('http://localhost:3000/checkout', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await response.json();
  console.log(label, response.status, body.message);
  if (body.problems) console.log('   ', body.problems.join(' | '));
}

(async () => {
  await Promise.all([
    checkout(tokenA, 'Person A:'),
    checkout(tokenB, 'Person B:'),
  ]);
})();
