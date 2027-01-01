/**
 * Centralized ZYBAR email service (Resend).
 * All server-side emails should go through sendEmail() here.
 */
const { Resend } = require('resend');

const DEFAULT_FROM = 'ZYBAR <support@zybar.shop>';
const DEFAULT_REPLY_TO = 'zybar.info@gmail.com';

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

/**
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
function getEmailConfig(env) {
  const e = env || process.env;
  return {
    apiKey: (e && e.RESEND_API_KEY) || '',
    from: (e && e.RESEND_FROM_EMAIL) || DEFAULT_FROM,
    replyTo: (e && e.RESEND_REPLY_TO) || DEFAULT_REPLY_TO,
    // Every outgoing email is BCC'd here so the store inbox has a copy. Set EMAIL_COPY_TO=off to stop.
    copyTo: (e && e.EMAIL_COPY_TO) || (e && e.RESEND_REPLY_TO) || DEFAULT_REPLY_TO
  };
}

/**
 * Send an email via Resend with shared From + Reply-To defaults.
 * @param {{ to: string|string[], subject: string, html: string, bcc?: string|string[], replyTo?: string, headers?: Record<string, string>, idempotencyKey?: string, env?: NodeJS.ProcessEnv|Record<string, string|undefined> }} options
 */
async function sendEmail({ to, subject, html, bcc, replyTo, headers, idempotencyKey, env }) {
  const config = getEmailConfig(env);

  if (!config.apiKey) {
    return { ok: false, error: 'RESEND_API_KEY is not configured' };
  }
  if (!to) {
    return { ok: false, error: 'Missing email recipient' };
  }
  if (!String(subject || '').trim()) {
    return { ok: false, error: 'Missing email subject' };
  }
  if (!String(html || '').trim()) {
    return { ok: false, error: 'Missing email html body' };
  }

  const recipients = Array.isArray(to)
    ? to.map(function (addr) {
        return String(addr).trim();
      })
    : [String(to).trim()];

  const payload = {
    from: config.from,
    replyTo: replyTo || config.replyTo,
    to: recipients,
    subject: String(subject).trim(),
    html: String(html)
  };
  const lowerRecipients = recipients.map(function (addr) {
    return addr.toLowerCase();
  });
  const bccList = (Array.isArray(bcc) ? bcc : bcc ? [bcc] : [])
    .concat(String(config.copyTo).toLowerCase() === 'off' ? [] : [config.copyTo])
    .map(function (addr) {
      return String(addr).trim();
    })
    .filter(function (addr, i, list) {
      const lower = addr.toLowerCase();
      return (
        isValidEmail(addr) &&
        lowerRecipients.indexOf(lower) < 0 &&
        list.findIndex(function (other) {
          return other.toLowerCase() === lower;
        }) === i
      );
    });
  if (bccList.length) payload.bcc = bccList;
  if (headers && Object.keys(headers).length) payload.headers = headers;

  const resend = new Resend(config.apiKey);
  const { data, error } = await resend.emails.send(
    payload,
    idempotencyKey ? { idempotencyKey: idempotencyKey } : undefined
  );

  if (error) {
    return {
      ok: false,
      error: (error && (error.message || error.name)) || 'Failed to send email',
      errorName: (error && error.name) || ''
    };
  }

  return { ok: true, data: data };
}

/**
 * Admin test email API helper.
 * @param {{ to?: string, subject?: string, html?: string }} body
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
async function sendAdminEmail(body, env) {
  const to = String((body && body.to) || '')
    .trim()
    .toLowerCase();
  const subject = String((body && body.subject) || '').trim();
  const html = String((body && body.html) || '').trim();

  if (!isValidEmail(to)) {
    return {
      status: 400,
      json: { success: false, error: 'A valid recipient email is required.' }
    };
  }
  if (!subject) {
    return { status: 400, json: { success: false, error: 'Subject is required.' } };
  }
  if (!html) {
    return {
      status: 400,
      json: { success: false, error: 'HTML message is required.' }
    };
  }

  const result = await sendEmail({ to, subject, html, env });
  if (!result.ok) {
    return {
      status: result.error === 'RESEND_API_KEY is not configured' ? 500 : 500,
      json: { success: false, error: result.error || 'Failed to send email' }
    };
  }

  return { status: 200, json: { success: true } };
}

module.exports = {
  DEFAULT_FROM,
  DEFAULT_REPLY_TO,
  getEmailConfig,
  sendEmail,
  sendAdminEmail
};
