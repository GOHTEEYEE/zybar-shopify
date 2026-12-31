/**
 * Check that the public Supabase anon key cannot read customer orders, profiles or activity.
 * Only asks for row counts; never downloads or prints customer data.
 *
 *   node scripts/verify-orders-access.js
 *     After both 20261231 migrations: fails while the anon key can still see them.
 *   node scripts/verify-orders-access.js --deployed https://<store domain>
 *     Before the migrations: fails unless the live admin already loads orders
 *     through /api/admin/orders and the admin endpoints refuse anonymous calls.
 */
const fs = require('fs');
const path = require('path');

// Admin endpoints that return customer or store data. All must refuse anonymous calls.
const ADMIN_ROUTES = [
  '/api/admin/orders?limit=1',
  '/api/chatbot-conversations?limit=1',
  '/api/contact-inquiries',
  '/api/customer-activity',
  '/api/customer-activity/detail',
  '/api/customer-activity/leads',
  '/api/customer-activity/custom-leads',
  '/api/customer-activity/abandoned',
  '/api/customer-activity/countries',
  '/api/customer-activity/traffic',
  '/api/analytics/dashboard',
  '/api/analytics/overview',
  '/api/analytics/funnel',
  '/api/analytics/carts',
  '/api/analytics/abandoned',
  '/api/analytics/trends',
  '/api/analytics/distributions',
  '/api/analytics/products',
  '/api/analytics/traffic',
  '/api/analytics/geo-traffic',
  '/api/analytics/realtime',
  '/api/analytics/metric/orders/summary',
  '/api/analytics/metric/orders/rows'
];
const ADMIN_FILES = ['utils', 'orders', 'customers', 'dashboard', 'analytics', 'router'];
// Tables the migrations close. Any visible row fails the check.
const CLOSED_TABLES = ['orders', 'customer_profiles', 'events', 'sessions', 'page_views'];
// Other tables holding customer data. Reported, but they do not fail the check.
const OTHER_TABLES = [
  'analytics_visitors',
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
  const statuses = await Promise.all(ADMIN_ROUTES.map(async function (route) {
    const res = await fetch(new URL(route, base));
    if (res.body) await res.body.cancel();
    return res.status;
  }));
  ADMIN_ROUTES.forEach(function (route, i) {
    report(statuses[i] === 401, route + ' without login returns ' + statuses[i] + ' (want 401)');
  });
  const auth = await (await fetch(new URL('/admin/auth.js?check=' + Date.now(), base))).text();
  report(auth.includes('customer-activity'), 'admin/auth.js sends the login token to those routes');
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

  for (const table of CLOSED_TABLES) {
    const result = await access(table);
    report(result.rows === 0, table + ' with the anon key: ' + result.text);
  }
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
