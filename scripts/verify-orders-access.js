/**
 * Check that the public Supabase anon key cannot read customer orders.
 * Only asks for row counts; never downloads or prints customer data.
 *
 *   node scripts/verify-orders-access.js
 *     After the migration: fails while the anon key can still see orders.
 *   node scripts/verify-orders-access.js --deployed https://<store domain>
 *     Before the migration: fails unless the live admin already loads orders
 *     through /api/admin/orders and that endpoint refuses anonymous calls.
 */
const fs = require('fs');
const path = require('path');

const ADMIN_FILES = ['utils', 'orders', 'customers', 'dashboard', 'analytics', 'router'];
// Other tables holding customer data. Reported, but they do not fail the check.
const OTHER_TABLES = [
  'customer_profiles', 'events', 'sessions', 'page_views', 'analytics_visitors',
  'custom_orders', 'custom_leads', 'checkout_snapshots', 'cart_sessions', 'cart_session_items',
  'newsletter_subscribers', 'contact_inquiries', 'luneva_inquiries', 'lead_journeys',
  'action_queue', 'campaign_send_logs', 'marketing_history', 'email_events',
  'chatbot_sessions', 'chatbot_messages', 'profiles', 'admin_codes'
];

let failed = false;
function report(ok, message) {
  if (!ok) failed = true;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + message);
}

async function checkDeployed(base) {
  const api = await fetch(new URL('/api/admin/orders?limit=1', base));
  report(api.status === 401, '/api/admin/orders without login returns ' + api.status + ' (want 401)');
  for (const name of ADMIN_FILES) {
    const res = await fetch(new URL('/admin/' + name + '.js?check=' + Date.now(), base));
    const source = await res.text();
    const usesAnonKey = /\.from\(\s*['"]orders['"]/.test(source);
    const current = name !== 'utils' || source.includes('/api/admin/orders');
    report(
      res.ok && !usesAnonKey && current,
      'admin/' + name + '.js ' +
        (!res.ok ? 'returned ' + res.status
          : usesAnonKey ? 'still reads orders with the anon key'
          : current ? 'is the new version' : 'is the old version')
    );
  }
}

async function checkAnonKey() {
  const config = fs.readFileSync(path.join(__dirname, '..', 'admin', 'config.js'), 'utf8');
  const url = config.match(/https:\/\/[a-z0-9]+\.supabase\.co/)[0];
  const key = config.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)[0];

  async function access(table) {
    const res = await fetch(url + '/rest/v1/' + table + '?select=*&limit=0', {
      method: 'HEAD',
      headers: { apikey: key, Authorization: 'Bearer ' + key, Prefer: 'count=exact' }
    });
    if (res.status === 401 || res.status === 403) return { rows: 0, text: 'access denied' };
    const count = /\/(\d+)$/.exec(res.headers.get('content-range') || '');
    if (!res.ok || !count) throw new Error(table + ': unexpected response ' + res.status);
    return { rows: Number(count[1]), text: count[1] + ' rows visible' };
  }

  const orders = await access('orders');
  report(orders.rows === 0, 'orders with the anon key: ' + orders.text);
  for (const table of OTHER_TABLES) {
    const result = await access(table);
    console.log((result.rows ? 'WARN  ' : 'ok    ') + table + ': ' + result.text);
  }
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
