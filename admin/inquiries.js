/**
 * Admin Inquiries - view contact form submissions.
 * Uses backend /api/admin/contact-inquiries (admin session; Supabase first, local fallback).
 */
window.renderAdmininquiries = function (container) {
  if (!container) return;

  container.innerHTML =
    '<h2 class="admin-page-title">Inquiries</h2>' +
    '<div class="admin-card">' +
    '  <div class="admin-customers-header">' +
    '    <h3 style="margin:0;">Contact Requests</h3>' +
    '    <button id="inquiriesLoadBtn" class="admin-btn-primary" style="width:auto;padding:0.55rem 0.9rem;margin:0;">Refresh</button>' +
    '  </div>' +
    '  <p id="inquiriesMeta" style="margin:0 0 10px;color:#6b7280;font-size:13px;">Loading inquiries...</p>' +
    '  <div class="admin-table-wrap">' +
    '    <table class="admin-table admin-table-customers">' +
    '      <thead><tr>' +
    '        <th>Created</th>' +
    '        <th>Name</th>' +
    '        <th>Email</th>' +
    '        <th>Phone</th>' +
    '        <th>Car Model Interest</th>' +
    '        <th>Message</th>' +
    '        <th></th>' +
    '      </tr></thead>' +
    '      <tbody id="inquiriesTableBody"><tr><td colspan="7" class="admin-cell-empty">No data loaded.</td></tr></tbody>' +
    '    </table>' +
    '  </div>' +
    '</div>';

  var loadBtn = document.getElementById('inquiriesLoadBtn');
  var tbody = document.getElementById('inquiriesTableBody');
  var meta = document.getElementById('inquiriesMeta');
  var rowsById = {};

  if (!document.getElementById('inquiryReplyStyles')) {
    var style = document.createElement('style');
    style.id = 'inquiryReplyStyles';
    style.textContent =
      '.inq-reply-btn{background:#fff;border:1px solid #d1d5db;border-radius:8px;padding:6px 12px;font-size:13px;cursor:pointer;white-space:nowrap;}' +
      '.inq-reply-btn:hover{border-color:#2563eb;color:#2563eb;}' +
      '.inq-replied{display:inline-block;margin-bottom:6px;font-size:12px;color:#047857;background:#ecfdf5;border-radius:9999px;padding:2px 8px;white-space:nowrap;}' +
      '.inq-reply-row td{background:#f9fafb;}' +
      '.inq-reply-box{display:grid;gap:8px;max-width:720px;}' +
      '.inq-reply-box label{font-size:12px;color:#6b7280;}' +
      '.inq-reply-box input,.inq-reply-box textarea{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid #d1d5db;border-radius:8px;font:inherit;font-size:14px;}' +
      '.inq-reply-box textarea{min-height:140px;resize:vertical;}' +
      '.inq-reply-actions{display:flex;gap:8px;align-items:center;}' +
      '.inq-reply-status{font-size:13px;color:#6b7280;}' +
      '.inq-last-reply{font-size:13px;color:#4b5563;white-space:pre-wrap;border-left:3px solid #d1d5db;padding-left:10px;}';
    document.head.appendChild(style);
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatDate(str) {
    if (!str) return '—';
    var d = new Date(str);
    if (isNaN(d.getTime())) return str;
    var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() + ' ' +
      String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function setMeta(text, isErr) {
    if (!meta) return;
    meta.textContent = text;
    meta.style.color = isErr ? '#b91c1c' : '#6b7280';
  }

  async function loadInquiries() {
    loadBtn.disabled = true;
    setMeta('Loading inquiries...', false);
    try {
      var res = await fetch('/api/admin/contact-inquiries', {
        method: 'GET'
      });
      var json = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(json.error || 'Failed to load inquiries.');
      var data = Array.isArray(json.data) ? json.data : [];
      rowsById = {};
      data.forEach(function (r) { if (r.id) rowsById[r.id] = r; });
      if (!data.length) {
        tbody.innerHTML = '<tr><td colspan="7" class="admin-cell-empty">No inquiries yet.</td></tr>';
      } else {
        tbody.innerHTML = data.map(function (r) {
          return '<tr>' +
            '<td>' + escapeHtml(formatDate(r.created_at)) + '</td>' +
            '<td class="admin-cell-name">' + escapeHtml(r.name || '-') + '</td>' +
            '<td>' + escapeHtml(r.email || '-') + '</td>' +
            '<td>' + escapeHtml(r.phone || '-') + '</td>' +
            '<td>' + escapeHtml(r.car_model_interest || '-') + '</td>' +
            '<td style="max-width:260px;white-space:normal;">' + escapeHtml(r.message || '-') + '</td>' +
            '<td>' + actionCell(r) + '</td>' +
            '</tr>';
        }).join('');
      }
      setMeta('Loaded ' + data.length + ' inquiries. Source: ' + (json.source || 'unknown') + '.', false);
    } catch (err) {
      tbody.innerHTML = '<tr><td colspan="7" class="admin-cell-empty">Unable to load inquiries.</td></tr>';
      setMeta(err && err.message ? err.message : 'Unable to load inquiries.', true);
    } finally {
      loadBtn.disabled = false;
    }
  }

  function actionCell(r) {
    if (!r.id || !r.email) return '';
    var badge = r.replied_at
      ? '<div class="inq-replied" title="' + escapeHtml(formatDate(r.replied_at)) + '">Replied</div><br/>'
      : '';
    return badge + '<button type="button" class="inq-reply-btn" data-inquiry-id="' + escapeHtml(r.id) + '">' +
      (r.replied_at ? 'Reply again' : 'Reply') + '</button>';
  }

  function closeReplyRows() {
    Array.prototype.forEach.call(tbody.querySelectorAll('.inq-reply-row'), function (el) { el.remove(); });
  }

  function openReply(btn) {
    var id = btn.getAttribute('data-inquiry-id');
    var r = rowsById[id];
    var tr = btn.closest('tr');
    if (!r || !tr) return;
    var alreadyOpen = tr.nextElementSibling && tr.nextElementSibling.classList.contains('inq-reply-row');
    closeReplyRows();
    if (alreadyOpen) return;

    var row = document.createElement('tr');
    row.className = 'inq-reply-row';
    row.innerHTML =
      '<td colspan="7"><div class="inq-reply-box">' +
      '<div><strong>Reply to ' + escapeHtml(r.name || r.email) + '</strong> &lt;' + escapeHtml(r.email) + '&gt;</div>' +
      (r.last_reply
        ? '<label>Last reply (' + escapeHtml(formatDate(r.replied_at)) + ')</label><div class="inq-last-reply">' + escapeHtml(r.last_reply) + '</div>'
        : '') +
      '<label>Subject</label><input type="text" class="inq-subject" value="Re: Your message to ZYBAR" />' +
      '<label>Message</label><textarea class="inq-message" placeholder="Write your reply. A greeting with their name and their original message are added to the email automatically."></textarea>' +
      '<div class="inq-reply-actions">' +
      '<button type="button" class="admin-btn-primary inq-send" style="width:auto;padding:0.5rem 1rem;margin:0;">Send email</button>' +
      '<button type="button" class="inq-reply-btn inq-cancel">Cancel</button>' +
      '<span class="inq-reply-status"></span>' +
      '</div></div></td>';
    tr.parentNode.insertBefore(row, tr.nextSibling);

    var textarea = row.querySelector('.inq-message');
    var subjectInput = row.querySelector('.inq-subject');
    var sendBtn = row.querySelector('.inq-send');
    var status = row.querySelector('.inq-reply-status');
    textarea.focus();

    row.querySelector('.inq-cancel').addEventListener('click', function () { row.remove(); });
    sendBtn.addEventListener('click', async function () {
      var message = textarea.value.trim();
      if (!message) {
        status.textContent = 'Write a message first.';
        status.style.color = '#b91c1c';
        return;
      }
      if (!window.confirm('Send this reply to ' + r.email + '?')) return;
      sendBtn.disabled = true;
      status.style.color = '#6b7280';
      status.textContent = 'Sending...';
      try {
        var res = await fetch('/api/admin/contact-inquiries/' + encodeURIComponent(id) + '/reply', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ subject: subjectInput.value, message: message })
        });
        var out = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(out.error || 'Failed to send reply.');
        r.replied_at = out.replied_at;
        r.last_reply = message;
        btn.parentNode.innerHTML = actionCell(r);
        row.innerHTML = '<td colspan="7"><span style="color:#047857;">Reply sent to ' + escapeHtml(r.email) + '.</span>' +
          (out.saved === false ? ' <span style="color:#b45309;">(Not saved as replied: run the contact_inquiry_replies migration.)</span>' : '') +
          '</td>';
        setTimeout(function () { row.remove(); }, 4000);
      } catch (err) {
        status.style.color = '#b91c1c';
        status.textContent = err && err.message ? err.message : 'Failed to send reply.';
        sendBtn.disabled = false;
      }
    });
  }

  tbody.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('button[data-inquiry-id]');
    if (btn) openReply(btn);
  });

  if (loadBtn) loadBtn.addEventListener('click', loadInquiries);
  loadInquiries();
};
