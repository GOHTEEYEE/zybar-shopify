/**
 * Cloudflare version of requireAdminSession in server.js. Runs before every
 * function in functions/api. Anything not listed as public needs the bearer
 * token issued by POST /api/admin/auth/login, signed with the same secret.
 */
const PUBLIC_ROUTES = {
  '/api/analytics/track': ['POST'],
  '/api/chatbot': ['POST'],
  '/api/contact': ['POST'],
  '/api/member-pricing/status': ['POST'],
  '/api/newsletter/subscribe': ['POST'],
  '/api/reviews': ['GET', 'HEAD', 'POST'],
  '/api/track-order': ['POST']
};

function decodeBase64Url(value) {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, function (c) { return c.charCodeAt(0); });
}

async function hasAdminSession(request, env) {
  const secret = env.ADMIN_SESSION_SECRET || env.SUPABASE_SERVICE_ROLE_KEY;
  const authorization = request.headers.get('authorization') || '';
  const parts = authorization.indexOf('Bearer ') === 0 ? authorization.slice(7).split('.') : [];
  if (!secret || parts.length !== 2) return false;
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']
    );
    const valid = await crypto.subtle.verify(
      'HMAC', key, decodeBase64Url(parts[1]), encoder.encode(parts[0])
    );
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0])));
    return !!payload.email && Number(payload.exp) > Date.now();
  } catch (_) {
    return false;
  }
}

export async function onRequest(context) {
  const request = context.request;
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const methods = Object.hasOwn(PUBLIC_ROUTES, path) ? PUBLIC_ROUTES[path] : [];
  if (methods.includes(request.method) || (await hasAdminSession(request, context.env || {}))) {
    return context.next();
  }
  return new Response(JSON.stringify({ error: 'Admin authentication required.' }), {
    status: 401,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
  });
}
