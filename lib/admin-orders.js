/**
 * Admin order reads. Runs with the service role key, so every route using it
 * must sit behind requireAdminSession.
 */
const ORDER_COLUMNS = [
  'id', 'stripe_session_id', 'stripe_payment_intent', 'visitor_id',
  'customer_name', 'customer_email', 'customer_phone',
  'shipping_address', 'city', 'state', 'postcode', 'country',
  'billing_address', 'billing_city', 'billing_state', 'billing_postcode', 'billing_country',
  'amount_total_cents', 'currency', 'product_slug', 'size', 'quantity', 'line_items',
  'status', 'shipping_method', 'payment_method', 'fulfillment_status', 'tracking_number',
  'refund_status', 'internal_notes', 'created_at', 'test_mode'
].join(',');
const SEARCH_COLUMNS =
  'id,stripe_session_id,customer_name,customer_email,product_slug,created_at';
const SEARCH_FIELDS = ['customer_name', 'customer_email', 'stripe_session_id', 'product_slug'];
const MAX_ORDERS = 1000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function isoDate(value, name) {
  if (value == null || value === '') return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) throw badRequest('Invalid ' + name + ' date.');
  return date.toISOString();
}

async function rowsOf(query) {
  const result = await query;
  if (result.error) throw result.error;
  return result.data;
}

/** Newest first. Optional `start` (inclusive) and `end` (exclusive) dates. */
async function listOrders(supabase, query) {
  const start = isoDate(query.start, 'start');
  const end = isoDate(query.end, 'end');
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 500, 1), MAX_ORDERS);
  let request = supabase.from('orders').select(ORDER_COLUMNS);
  if (start) request = request.gte('created_at', start);
  if (end) request = request.lt('created_at', end);
  return (await rowsOf(request.order('created_at', { ascending: false }).limit(limit))) || [];
}

async function searchOrders(supabase, q) {
  // Quoted below so commas and parentheses stay part of the term; the
  // characters that could end the quotes or act as wildcards are dropped.
  const term = String(q || '').replace(/["\\%*]/g, '').trim().slice(0, 100);
  if (term.length < 2) return [];
  const filter = SEARCH_FIELDS.map(function (field) {
    return field + '.ilike."%' + term + '%"';
  }).join(',');
  return (await rowsOf(
    supabase
      .from('orders')
      .select(SEARCH_COLUMNS)
      .or(filter)
      .order('created_at', { ascending: false })
      .limit(8)
  )) || [];
}

async function getOrder(supabase, id) {
  if (!UUID.test(String(id || ''))) return null;
  return rowsOf(supabase.from('orders').select(ORDER_COLUMNS).eq('id', id).maybeSingle());
}

module.exports = { listOrders, searchOrders, getOrder };
