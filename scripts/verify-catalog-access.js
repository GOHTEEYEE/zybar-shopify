/**
 * Check that the public Supabase anon key cannot change prices, discount codes
 * or products, and can still read what the store shows. Changes nothing: the
 * write probe is an update whose filter matches no row.
 *
 *   node scripts/verify-catalog-access.js
 *     After the migration: fails while the anon key still has write access.
 *     The product-images bucket cannot be probed without writing to it; the
 *     migration protects it and is all-or-nothing.
 *   node scripts/verify-catalog-access.js --deployed https://<store domain>
 *     Before the migration: fails unless the live admin already saves through
 *     /api/admin/... and those endpoints refuse anonymous calls.
 */
const fs = require('fs');
const path = require('path');

let failed = false;
function report(ok, message) {
  if (!ok) failed = true;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + message);
}

async function checkDeployed(base) {
  for (const route of ['pricing', 'products']) {
    const res = await fetch(new URL('/api/admin/' + route, base));
    report(res.status === 401, '/api/admin/' + route + ' without login returns ' + res.status + ' (want 401)');
  }
  // An older server also answers 401 for unknown /api/admin/ paths, so check the
  // admin files of the same deployment too.
  for (const name of ['catalog-api', 'pricing', 'products']) {
    const res = await fetch(new URL('/admin/' + name + '.js?check=' + Date.now(), base));
    const source = await res.text();
    const current = res.ok && source.includes('AdminCatalog');
    report(current, 'admin/' + name + '.js ' + (current ? 'is the new version' : 'is missing or old'));
  }
  const pricing = await fetch(new URL('/api/pricing', base));
  const catalog = await pricing.json();
  report(
    pricing.ok && Object.keys(catalog.products || {}).length > 0 && (catalog.shippingMethods || []).length > 0,
    '/api/pricing still lists products and shipping'
  );
}

async function checkAnonKey() {
  const config = fs.readFileSync(path.join(__dirname, '..', 'admin', 'config.js'), 'utf8');
  const url = config.match(/https:\/\/[a-z0-9]+\.supabase\.co/)[0];
  const key = config.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)[0];
  const headers = { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  const denied = (res) => res.status === 401 || res.status === 403;

  for (const [table, column] of [
    ['shipping_methods', 'code'],
    ['power_upgrades', 'power_type'],
    ['discount_codes', 'code'],
    ['products', 'id']
  ]) {
    const endpoint = url + '/rest/v1/' + table;
    const write = await fetch(endpoint + '?' + column + '=eq.__verify_no_such_row__', {
      method: 'PATCH',
      headers: headers,
      body: JSON.stringify(table === 'products' ? { name: 'x' } : { label: 'x' })
    });
    report(denied(write), table + ': write with the anon key returns ' + write.status + ' (want 401)');
    const read = await fetch(endpoint + '?select=' + column + '&limit=1', { headers: headers });
    const wantRead = table !== 'discount_codes';
    report(
      wantRead ? read.ok && (await read.json()).length > 0 : denied(read),
      table + ': read with the anon key returns ' + read.status + (wantRead ? ' with rows' : ' (want 401)')
    );
  }
  const rpc = await fetch(url + '/rest/v1/rpc/get_store_pricing', { method: 'POST', headers: headers, body: '{}' });
  report(denied(rpc), 'get_store_pricing() with the anon key returns ' + rpc.status + ' (want 401)');
}

const flag = process.argv.indexOf('--deployed');
const run = flag === -1 ? checkAnonKey() : checkDeployed(process.argv[flag + 1]);
run.then(
  function () {
    process.exitCode = failed ? 1 : 0;
  },
  function (err) {
    console.error('Could not complete the check:', err.message);
    process.exitCode = 2;
  }
);
