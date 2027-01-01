/**
 * Admin reply to a ZYBAR contact inquiry.
 * Sends the reply by email (Resend). The customer's answer goes to the
 * Reply-To inbox, and the original message is quoted under the reply.
 */
const C = require('./email-components.js');
const Email = require('./email.js');

const STORE_URL = 'https://www.zybar.shop';
const STORE_NAME = 'ZYBAR';
const SANS = "'Helvetica Neue', Helvetica, Arial, sans-serif";

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function paragraphs(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map(function (block) {
      return (
        '<p style="margin:0 0 14px;font-family:' +
        SANS +
        ';font-size:15px;line-height:1.65;color:#e4e4e7;">' +
        esc(block).replace(/\n/g, '<br/>') +
        '</p>'
      );
    })
    .join('');
}

function formatDate(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function renderReplyEmail(inquiry, replyText) {
  const name = String((inquiry && inquiry.name) || '').trim();
  const original = String((inquiry && inquiry.message) || '').trim();
  const sentOn = formatDate(inquiry && inquiry.created_at);

  const sections = [
    C.Header.render({
      href: STORE_URL + '/',
      logoUrl: STORE_URL + '/Image/email/zybar-logo.png',
      alt: STORE_NAME,
      width: 132
    }),
    '<tr><td class="px" style="padding:8px 36px 4px;">' +
      (name
        ? '<p style="margin:0 0 14px;font-family:' + SANS + ';font-size:15px;line-height:1.65;color:#e4e4e7;">Hi ' + esc(name) + ',</p>'
        : '') +
      paragraphs(replyText) +
      '<p style="margin:6px 0 0;font-family:' +
      SANS +
      ';font-size:15px;line-height:1.65;color:#a6a8b1;">Just reply to this email if you have any other questions.</p>' +
      '</td></tr>'
  ];

  if (original) {
    sections.push(
      '<tr><td class="px" style="padding:22px 36px 28px;">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
        '<td style="border-left:3px solid #3f3f46;padding:4px 0 4px 14px;">' +
        '<div style="font-family:' +
        SANS +
        ';font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:#71717a;padding-bottom:6px;">Your message' +
        (sentOn ? ' · ' + esc(sentOn) : '') +
        '</div>' +
        '<div style="font-family:' +
        SANS +
        ';font-size:14px;line-height:1.6;color:#a1a1aa;">' +
        esc(original).replace(/\n/g, '<br/>') +
        '</div></td></tr></table></td></tr>'
    );
  }

  sections.push(
    C.Footer.render({
      identity: STORE_NAME + ' · Tokyo, Japan',
      reason: 'You are receiving this because you contacted ZYBAR through our website.',
      contactHref: 'mailto:support@zybar.shop'
    })
  );

  return C.Shell.render({
    title: 'Re: Your message to ZYBAR',
    preheader: String(replyText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    sections: sections
  });
}

/**
 * Load the inquiry, email the reply, and stamp the row.
 * @returns {Promise<{ status: number, json: object }>}
 */
async function sendInquiryReply(supabase, inquiryId, body, env) {
  const replyText = String((body && body.message) || '').trim();
  const subject = String((body && body.subject) || '').trim() || 'Re: Your message to ZYBAR';

  if (!supabase) return { status: 503, json: { error: 'Supabase is not configured.' } };
  if (!inquiryId) return { status: 400, json: { error: 'Missing inquiry id.' } };
  if (!replyText) return { status: 400, json: { error: 'Reply message is required.' } };
  if (replyText.length > 10000) return { status: 400, json: { error: 'Reply is too long.' } };

  const found = await supabase
    .from('contact_inquiries')
    .select('inquiry_id,name,email,message,created_at')
    .eq('inquiry_id', inquiryId)
    .maybeSingle();
  if (found.error) return { status: 500, json: { error: 'Unable to load inquiry.' } };
  const inquiry = found.data;
  if (!inquiry) return { status: 404, json: { error: 'Inquiry not found.' } };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(inquiry.email || ''))) {
    return { status: 400, json: { error: 'This inquiry has no valid email address.' } };
  }

  // sendEmail() BCCs the store inbox, so this reply also lands in Gmail.
  const sent = await Email.sendEmail({
    to: inquiry.email,
    subject: subject,
    html: renderReplyEmail(inquiry, replyText),
    env: env
  });
  if (!sent.ok) return { status: 502, json: { error: sent.error || 'Failed to send email.' } };

  const repliedAt = new Date().toISOString();
  // Needs migration 20261129120000_contact_inquiry_replies.sql; the email is already sent if it is missing.
  let saved = true;
  try {
    const upd = await supabase
      .from('contact_inquiries')
      .update({ replied_at: repliedAt, last_reply: replyText })
      .eq('inquiry_id', inquiryId);
    if (upd.error) {
      saved = false;
      console.warn('contact_inquiries reply stamp failed:', upd.error.message || upd.error);
    }
  } catch (_) {
    saved = false;
  }

  return { status: 200, json: { ok: true, replied_at: repliedAt, saved: saved } };
}

/**
 * Email the store when a customer sends a contact message. Replying to that
 * email answers the customer. Capped so form spam cannot use up the mail quota.
 */
async function notifyStore(supabase, inquiry, env) {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recent = await supabase
    .from('contact_inquiries')
    .select('id')
    .gte('created_at', hourAgo)
    .limit(11);
  if (!recent.error && (recent.data || []).length > 10) return { sent: false, reason: 'rate_limited' };
  const line = function (label, value) {
    return value ? '<p><b>' + label + ':</b> ' + esc(value) + '</p>' : '';
  };
  const sent = await Email.sendEmail({
    to: Email.getEmailConfig(env).replyTo,
    replyTo: inquiry.email,
    subject: 'New customer message from ' + String(inquiry.name).replace(/\s+/g, ' ').slice(0, 80),
    html:
      line('Name', inquiry.name) +
      line('Email', inquiry.email) +
      line('Phone', inquiry.phone) +
      line('About', inquiry.car_model_interest) +
      '<p style="white-space:pre-wrap;">' +
      esc(inquiry.message) +
      '</p>',
    env: env
  });
  if (!sent.ok) throw new Error(sent.error);
  return { sent: true };
}

module.exports = {
  notifyStore, renderReplyEmail, sendInquiryReply };
