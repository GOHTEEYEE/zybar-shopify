/**
 * Admin writes for prices, discount codes and products. Runs with the service
 * role key, so every route using it must sit behind requireAdminSession.
 */
const crypto = require('crypto');

const IMAGE_BUCKET = 'product-images';
const IMAGE_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif'
};
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const IMAGE_PATH = /^[a-z0-9][a-z0-9-]*\.(jpg|png|webp|gif|avif)$/;
const MAX_PRICE = 100000;
const DISCOUNT_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const PRODUCT_COLUMNS =
  'id,name,slug,price_30x45_rm,price_40x60_rm,description,image_url,status,created_at';

/** An error whose message and status go to the admin page as they are. */
class CatalogError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) {
  return new CatalogError(status, message);
}

function text(value, name, max, required) {
  if (value != null && typeof value !== 'string') throw fail(400, name + ' must be text.');
  const out = String(value || '').trim();
  if (required && !out) throw fail(400, name + ' is required.');
  if (out.length > max) throw fail(400, name + ' is too long (max ' + max + ' characters).');
  return out || null;
}

function money(value, name, max) {
  const limit = max || MAX_PRICE;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > limit) {
    throw fail(400, name + ' must be a number from 0 to ' + limit + '.');
  }
  return Math.round(value * 100) / 100;
}

function flag(value, name) {
  if (typeof value !== 'boolean') throw fail(400, name + ' must be true or false.');
  return value;
}

function oneOf(value, name, allowed) {
  if (!allowed.includes(value)) throw fail(400, name + ' must be ' + allowed.join(' or ') + '.');
  return value;
}

/** Site path ("/Image/a.jpg") or http(s) URL; anything with another scheme is refused. */
function imageUrl(value) {
  const url = text(value, 'Image URL', 2000, false);
  if (!url || /^https?:\/\/[^\s]+$/i.test(url)) return url;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || /^[\\/]{2}/.test(url)) {
    throw fail(400, 'Image must be a site path or an http(s) URL.');
  }
  return url;
}

function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 120)
    .replace(/^-+|-+$/g, '');
}

function now() {
  return new Date().toISOString();
}

async function dataOf(query) {
  const result = await query;
  if (result.error) throw result.error;
  return result.data;
}

async function updateRow(supabase, table, keyColumn, key, row) {
  row.updated_at = now();
  const rows = await dataOf(supabase.from(table).update(row).eq(keyColumn, key).select(keyColumn));
  if (!rows || !rows.length) throw fail(404, 'Not found: ' + key);
}

async function getPricing(supabase) {
  const [shippingMethods, powerUpgrades, discountCodes] = await Promise.all([
    dataOf(supabase.from('shipping_methods').select('*').order('sort_order', { ascending: true })),
    dataOf(supabase.from('power_upgrades').select('*').order('power_type', { ascending: true })),
    dataOf(supabase.from('discount_codes').select('*').order('code', { ascending: true }))
  ]);
  return { shippingMethods, powerUpgrades, discountCodes };
}

async function updateShippingMethod(supabase, code, body) {
  const row = {
    label: text(body.label, 'Label', 200, true),
    description: text(body.description, 'Description', 500, false),
    price_usd: money(body.price_usd, 'Price'),
    is_default: flag(body.is_default, 'Default'),
    active: flag(body.active, 'Active')
  };
  await updateRow(supabase, 'shipping_methods', 'code', code, row);
  if (row.is_default) {
    await dataOf(
      supabase
        .from('shipping_methods')
        .update({ is_default: false, updated_at: now() })
        .neq('code', code)
    );
  }
}

async function updatePowerUpgrade(supabase, powerType, body) {
  await updateRow(supabase, 'power_upgrades', 'power_type', powerType, {
    label: text(body.label, 'Label', 200, true),
    price_usd: money(body.price_usd, 'Price'),
    active: flag(body.active, 'Active')
  });
}

function discountRow(body) {
  const type = oneOf(body.discount_type, 'Type', ['fixed', 'percent']);
  return {
    label: text(body.label, 'Label', 200, false),
    discount_type: type,
    value_usd: money(body.value_usd, 'Value', type === 'percent' ? 100 : MAX_PRICE),
    min_order_usd: money(body.min_order_usd, 'Minimum order'),
    active: flag(body.active, 'Active')
  };
}

/** Adds a code, or overwrites the code of the same name. */
async function saveDiscountCode(supabase, body) {
  const code = String(text(body.code, 'Code', 40, true)).toUpperCase();
  if (!DISCOUNT_CODE.test(code)) {
    throw fail(400, 'Code may only use letters, numbers, hyphens and underscores.');
  }
  const row = Object.assign({ code: code, updated_at: now() }, discountRow(body));
  await dataOf(supabase.from('discount_codes').upsert(row, { onConflict: 'code' }));
}

async function updateDiscountCode(supabase, code, body) {
  await updateRow(supabase, 'discount_codes', 'code', code, discountRow(body));
}

async function listProducts(supabase) {
  return (await dataOf(
    supabase.from('products').select(PRODUCT_COLUMNS).order('created_at', { ascending: false })
  )) || [];
}

function productRow(body) {
  const price30 = money(body.price_30x45, 'Price 30x45');
  return {
    name: text(body.name, 'Product name', 200, true),
    price_rm: price30,
    price_30x45_rm: price30,
    price_40x60_rm: money(body.price_40x60, 'Price 40x60'),
    description: text(body.description, 'Description', 20000, false),
    image_url: imageUrl(body.image_url),
    status: oneOf(body.status, 'Status', ['active', 'deactive'])
  };
}

/** Adds a product, or overwrites the product with the same slug. */
async function saveProduct(supabase, body) {
  const row = productRow(body);
  const slug = slugify(text(body.slug, 'Slug', 120, false) || row.name);
  if (!slug) throw fail(400, 'Slug must contain letters or numbers.');
  Object.assign(row, { id: slug, slug: slug, updated_at: now() });
  await dataOf(supabase.from('products').upsert(row, { onConflict: 'id' }));
}

async function updateProduct(supabase, id, body) {
  await updateRow(supabase, 'products', 'id', id, productRow(body));
}

/**
 * One-time signed upload for one new file. The browser sends the image straight
 * to storage with it, because Vercel rejects request bodies over 4.5 MB.
 */
async function createImageUpload(supabase, body) {
  const ext = Object.hasOwn(IMAGE_TYPES, body.type) ? IMAGE_TYPES[body.type] : null;
  if (!ext) throw fail(400, 'Image must be JPG, PNG, WebP, GIF or AVIF.');
  if (!Number.isInteger(body.size) || body.size < 1 || body.size > MAX_IMAGE_BYTES) {
    throw fail(400, 'Image must be under 20 MB.');
  }
  const path =
    (slugify(body.slug) || 'product') + '-' + Date.now() + '-' +
    crypto.randomBytes(4).toString('hex') + '.' + ext;
  const bucket = supabase.storage.from(IMAGE_BUCKET);
  const signed = await dataOf(bucket.createSignedUploadUrl(path));
  return { path: path, token: signed.token, url: bucket.getPublicUrl(path).data.publicUrl };
}

/** Deletes an uploaded image, unless a product still shows it. */
async function deleteImage(supabase, path) {
  if (!IMAGE_PATH.test(path)) throw fail(400, 'Invalid image path.');
  // IMAGE_PATH leaves no LIKE wildcard in the path.
  const used = await dataOf(
    supabase.from('products').select('id').like('image_url', '%/' + path + '%').limit(1)
  );
  if (used && used.length) throw fail(409, 'This image is still used by ' + used[0].id + '.');
  await dataOf(supabase.storage.from(IMAGE_BUCKET).remove([path]));
}

module.exports = {
  CatalogError,
  getPricing,
  updateShippingMethod,
  updatePowerUpgrade,
  saveDiscountCode,
  updateDiscountCode,
  listProducts,
  saveProduct,
  updateProduct,
  createImageUpload,
  deleteImage
};
