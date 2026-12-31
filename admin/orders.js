/**
 * Admin Orders — list + order details from Supabase (real data only).
 */
window.renderAdminorders = function (container) {
  if (!container) return;

  var U = window.AdminUtils || {};
  var hash = (window.location.hash || '#orders').slice(1).split('?')[0];
  var parts = hash.split('/');
  var detailId = parts[1] || null;
  var allOrders = [];
  var searchQ = '';

  function escapeHtml(v) {
    return U.escapeHtml ? U.escapeHtml(v) : String(v == null ? '' : v);
  }

  function withFrom(target) {
    return U.withFrom ? U.withFrom(target) : String(target || '');
  }

  function backLink(defaultHref, defaultLabel) {
    return U.backLinkHtml
      ? U.backLinkHtml(defaultHref, defaultLabel)
      : '<a href="#' +
          escapeHtml(String(defaultHref || 'orders').replace(/^#/, '')) +
          '" class="admin-back-link">← ' +
          escapeHtml(defaultLabel || 'Back') +
          '</a>';
  }

  function formatUsdCents(cents) {
    return U.formatUsdCents ? U.formatUsdCents(cents) : 'US$' + ((Number(cents) || 0) / 100).toFixed(2);
  }

  function formatDateTime(iso) {
    return U.formatDateTime ? U.formatDateTime(iso) : String(iso || '—');
  }

  function orderNumber(o) {
    if (!o) return '—';
    if (o.stripe_session_id) return String(o.stripe_session_id).slice(0, 18);
    return String(o.id || '').slice(0, 8).toUpperCase();
  }

  function productLabel(o) {
    if (Array.isArray(o.line_items) && o.line_items.length) {
      return o.line_items
        .map(function (li) {
          return (li.name || li.productSlug || li.slug || 'Item') + (li.quantity ? ' ×' + li.quantity : '');
        })
        .join(', ');
    }
    var name = (o.product_slug || '')
      .replace(/-/g, ' ')
      .replace(/\b\w/g, function (c) {
        return c.toUpperCase();
      });
    if (!name) return '—';
    return name + (o.size ? ' [' + o.size + ']' : '') + (o.quantity > 1 ? ' ×' + o.quantity : '');
  }

  function paymentStatus(o) {
    var s = String(o.status || '').toLowerCase();
    if (o.refund_status === 'full') return 'Refunded';
    if (o.refund_status === 'partial') return 'Partial refund';
    if (s === 'paid' || s === 'completed' || s === 'no_payment_required') return 'Paid';
    if (s === 'unpaid' || s === 'pending') return 'Pending';
    if (s === 'canceled' || s === 'cancelled') return 'Cancelled';
    return o.status || '—';
  }

  function badgeClass(label) {
    var v = String(label || '').toLowerCase();
    if (v.indexOf('paid') !== -1 || v.indexOf('deliver') !== -1) return 'admin-badge-delivered';
    if (v.indexOf('ship') !== -1 || v.indexOf('transit') !== -1 || v.indexOf('process') !== -1)
      return 'admin-badge-transit';
    if (v.indexOf('cancel') !== -1 || v.indexOf('refund') !== -1) return 'admin-badge-processing';
    return 'admin-badge-processing';
  }

  function formatAddress(parts) {
    return parts
      .filter(function (p) {
        return p && String(p).trim();
      })
      .join(', ') || '—';
  }

  function isPriority(o) {
    return /priority|express|fast/i.test(String((o && o.shipping_method) || ''));
  }

  function shippingLabel(o) {
    var code = String((o && o.shipping_method) || '').trim();
    if (!code) return 'Not recorded';
    if (isPriority(o)) return 'Priority';
    return code.charAt(0).toUpperCase() + code.slice(1);
  }

  function shippingBadge(o) {
    return (
      '<span class="order-ship-badge' +
      (isPriority(o) ? ' is-priority' : '') +
      '">' +
      escapeHtml(shippingLabel(o)) +
      '</span>'
    );
  }

  function sizeLabel(size) {
    var m = /^(\d+)\s*x\s*(\d+)$/i.exec(String(size || '').trim());
    return m ? m[1] + ' × ' + m[2] + ' cm' : size || 'Not recorded';
  }

  function powerLabel(power) {
    if (!power) return 'Not recorded';
    return power === 'dual' ? 'USB + Battery' : power === 'usb' ? 'USB only' : power;
  }

  function countryName(code) {
    var c = String(code || '').trim();
    if (!/^[A-Za-z]{2}$/.test(c)) return c;
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' }).of(c.toUpperCase()) || c;
    } catch (_) {
      return c;
    }
  }

  function orderItems(o) {
    if (Array.isArray(o.line_items) && o.line_items.length) return o.line_items;
    // Without line items, orders.quantity can include the shipping line, so only
    // trust it on single-product orders.
    return [{ slug: o.product_slug, size: o.size, quantity: o.product_slug ? o.quantity : null, unrecorded: !o.product_slug }];
  }

  function unitCount(o) {
    return orderItems(o).reduce(function (sum, li) {
      return sum + (Number(li.quantity) || 1);
    }, 0);
  }

  function zoomImage(sources, label) {
    return (
      '<button type="button" class="order-zoom" data-label="' +
      escapeHtml(label) +
      '" aria-label="Enlarge image: ' +
      escapeHtml(label) +
      '"><img src="' +
      escapeHtml(sources[0]) +
      '" data-fallbacks="' +
      escapeHtml(sources.slice(1).join('|')) +
      '" alt="' +
      escapeHtml(label) +
      '" /><span class="order-zoom-hint">Click to enlarge</span></button>'
    );
  }

  function itemHtml(li) {
    var slug = li.productSlug || li.slug || '';
    var name = li.name || (slug ? productLabel({ product_slug: slug }) : 'Product not recorded');
    var qty = Number(li.quantity) || 1;
    var unit = Number(li.unitAmountUSD);
    var custom = li.customConfig || {};
    var photos = (Array.isArray(custom.photos) ? custom.photos : []).filter(function (p) {
      return p && /^https?:\/\//i.test(p.url || '');
    });
    var images = photos.length
      ? photos
          .map(function (p, i) {
            return zoomImage([p.url], 'Customer photo ' + (i + 1));
          })
          .join('')
      : slug
        ? zoomImage(
            ['-1.webp', '-1.jpg', '-1-on.webp', '-1-on.jpg'].map(function (end) {
              return '/Image/' + encodeURIComponent(slug) + end;
            }),
            name
          )
        : '';
    var vehicle = [custom.vehicleBrand, custom.vehicleModel, custom.vehicleYear].filter(Boolean).join(' ');
    var request = custom.specialRequests || custom.lightingPreference || '';
    return (
      '<div class="order-item"><div class="order-item-images">' +
      images +
      '</div><div class="order-item-info"><h4>' +
      escapeHtml(name) +
      '</h4><dl class="order-specs">' +
      row('Size', sizeLabel(li.size)) +
      row('Power', powerLabel(li.powerType)) +
      row('Quantity', li.unrecorded ? 'Not recorded' : qty) +
      (unit > 0 ? row('Price each', 'US$' + unit.toFixed(2)) : '') +
      '</dl>' +
      (vehicle ? '<p><strong>Vehicle:</strong> ' + escapeHtml(vehicle) + '</p>' : '') +
      (request ? '<p><strong>Customer request:</strong> ' + escapeHtml(request) + '</p>' : '') +
      '</div></div>'
    );
  }

  function addressLines(order) {
    return [
      order.customer_name,
      order.shipping_address,
      [order.city, [order.state, order.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', '),
      countryName(order.country)
    ].filter(Boolean);
  }

  function priceRows(order, checkout) {
    var items = orderItems(order);
    var total = Number(order.amount_total_cents) || 0;
    var priced =
      String(order.currency || 'usd').toLowerCase() === 'usd' &&
      items.every(function (li) {
        return Number(li.unitAmountUSD) > 0;
      });
    var html = '';
    if (priced) {
      var subtotal = items.reduce(function (sum, li) {
        return sum + Math.round(Number(li.unitAmountUSD) * 100) * (Number(li.quantity) || 1);
      }, 0);
      html += row('Products', formatUsdCents(subtotal));
      if (checkout) {
        // The total is what was charged, so the remainder is the shipping fee.
        var discount = Math.round((Number(checkout.discount_usd) || 0) * 100);
        var shippingFee = total - subtotal + discount;
        if (shippingFee >= 0) {
          if (discount) {
            html += row(
              'Discount' + (checkout.discount_code ? ' (' + checkout.discount_code + ')' : ''),
              '−' + formatUsdCents(discount)
            );
          }
          html += row(shippingLabel(order) + ' shipping', formatUsdCents(shippingFee));
        }
      }
    }
    var currency = String(order.currency || 'usd').toUpperCase();
    return (
      html +
      '<div class="order-total"><dt>Total paid</dt><dd>' +
      escapeHtml(
        currency === 'USD' ? formatUsdCents(total) : currency + ' ' + (total / 100).toFixed(2)
      ) +
      '</dd></div>'
    );
  }

  function openLightbox(src, label) {
    var opener = document.activeElement;
    var dialog = document.createElement('dialog');
    dialog.className = 'order-lightbox';
    dialog.setAttribute('aria-label', label);
    dialog.innerHTML =
      '<button type="button" class="order-lightbox-close" aria-label="Close">×</button>' +
      '<img src="' + escapeHtml(src) + '" alt="' + escapeHtml(label) + '" />' +
      '<p>' + escapeHtml(label) +
      ' · <a href="' + escapeHtml(src) + '" target="_blank" rel="noopener">Open original</a></p>';
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog || e.target.closest('.order-lightbox-close')) dialog.close();
    });
    dialog.addEventListener('close', function () {
      dialog.remove();
      if (opener && opener.focus) opener.focus();
    });
    document.body.appendChild(dialog);
    dialog.showModal();
  }

  function bindDetailExtras(order) {
    container.querySelectorAll('.order-zoom').forEach(function (btn) {
      var img = btn.querySelector('img');
      var fallbacks = (img.getAttribute('data-fallbacks') || '').split('|').filter(Boolean);
      function nextSource() {
        if (fallbacks.length) img.src = fallbacks.shift();
        else btn.hidden = true;
      }
      img.addEventListener('error', nextSource);
      if (img.complete && !img.naturalWidth) nextSource();
      btn.addEventListener('click', function () {
        openLightbox(img.src, btn.getAttribute('data-label'));
      });
    });
    var copyBtn = document.getElementById('orderCopyAddress');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var text = addressLines(order).concat(order.customer_phone || []).join('\n');
        Promise.resolve()
          .then(function () {
            return navigator.clipboard.writeText(text);
          })
          .then(
            function () {
              copyBtn.textContent = 'Copied';
            },
            function () {
              copyBtn.textContent = 'Copy failed';
            }
          )
          .then(function () {
            setTimeout(function () {
              copyBtn.textContent = 'Copy address';
            }, 1600);
          });
      });
    }
  }

  function loadShippingNote(order) {
    var orderId = order.id;
    fetch('/api/admin/orders/' + encodeURIComponent(orderId) + '/shipping')
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        if (!data) return;
        var priceEl = document.getElementById('orderPriceRows');
        if (priceEl && data.checkout) priceEl.innerHTML = priceRows(order, data.checkout);
        var carrierEl = document.getElementById('orderCarrier');
        if (carrierEl && data.carrier) carrierEl.value = data.carrier;
        var note = document.getElementById('orderShippingNote');
        if (!note) return;
        var lines = [];
        var notice = data.notice;
        if (notice && notice.notified) {
          var when = notice.created_at ? formatDateTime(notice.created_at) : '';
          lines.push(
            'Shipping email sent' +
              (notice.tracking_number ? ' · ' + notice.tracking_number : '') +
              (when ? ' · ' + when : '')
          );
        }
        var delivery = data.delivery;
        if (delivery && delivery.notified) {
          var deliveredAt = delivery.created_at ? formatDateTime(delivery.created_at) : '';
          lines.push('Delivery email sent' + (deliveredAt ? ' · ' + deliveredAt : ''));
        }
        note.className = 'ship-log';
        note.hidden = !lines.length;
        note.textContent = lines.join('\n');
      })
      .catch(function () {});
  }

  function shipStepsHtml(status) {
    var stage = String(status || 'unfulfilled');
    if (stage === 'cancelled') {
      return '<p class="ship-cancelled">Cancelled. Saving will not email the customer.</p>';
    }
    var index = stage === 'delivered' ? 2 : stage === 'shipped' ? 1 : 0;
    return (
      '<ol class="ship-steps">' +
      ['Confirmed', 'Shipped', 'Delivered']
        .map(function (label, i) {
          var cls = i < index ? 'is-done' : i === index ? 'is-current' : '';
          return '<li class="' + cls + '"><span>' + label + '</span></li>';
        })
        .join('') +
      '</ol>'
    );
  }

  function fulfillmentOptions(current) {
    return [
      ['unfulfilled', 'Unfulfilled'],
      ['processing', 'Processing'],
      ['shipped', 'Shipped'],
      ['delivered', 'Delivered'],
      ['cancelled', 'Cancelled']
    ]
      .map(function (pair) {
        return (
          '<option value="' +
          pair[0] +
          '"' +
          ((current || 'unfulfilled') === pair[0] ? ' selected' : '') +
          '>' +
          pair[1] +
          '</option>'
        );
      })
      .join('');
  }

  function selectCols() {
    return (
      'id,stripe_session_id,stripe_payment_intent,customer_name,customer_email,customer_phone,' +
      'shipping_address,city,state,postcode,country,' +
      'billing_address,billing_city,billing_state,billing_postcode,billing_country,' +
      'amount_total_cents,currency,product_slug,size,quantity,line_items,' +
      'status,shipping_method,payment_method,fulfillment_status,tracking_number,' +
      'refund_status,internal_notes,created_at,test_mode'
    );
  }

  function loadOrders() {
    var sb = window.supabase;
    if (!sb) return Promise.resolve([]);
    return sb
      .from('orders')
      .select(selectCols())
      .order('created_at', { ascending: false })
      .limit(500)
      .then(function (res) {
        if (res.error) {
          console.warn('Orders load:', res.error.message);
          return [];
        }
        return U.filterZybarOrders ? U.filterZybarOrders(res.data || []) : res.data || [];
      })
      .catch(function () {
        return [];
      });
  }

  function loadOrder(id) {
    var sb = window.supabase;
    if (!sb) return Promise.resolve(null);
    return sb
      .from('orders')
      .select(selectCols())
      .eq('id', id)
      .maybeSingle()
      .then(function (res) {
        return res.data || null;
      })
      .catch(function () {
        return null;
      });
  }

  function renderList() {
    container.innerHTML =
      '<div class="admin-page-header">' +
      '<h2 class="admin-page-title">Orders</h2>' +
      '<div class="admin-page-actions">' +
      '<input type="search" id="ordersSearch" class="admin-search-input" placeholder="Search orders, customers, email…" />' +
      '<button type="button" class="admin-btn-secondary" id="ordersExportCsv">Export CSV</button>' +
      '</div></div>' +
      '<div class="admin-card">' +
      '<div class="admin-table-wrap">' +
      '<table class="admin-table admin-table--compact">' +
      '<thead><tr>' +
      '<th>Order Number</th><th>Customer Name</th><th>Email</th><th>Country</th><th>Items</th><th>Total</th>' +
      '<th>Shipping Method</th><th>Payment Method</th><th>Payment Status</th><th>Fulfillment Status</th>' +
      '<th>Tracking Number</th><th>Created Time</th><th>Actions</th>' +
      '</tr></thead>' +
      '<tbody id="ordersTableBody"><tr><td colspan="13" class="admin-loading">Loading…</td></tr></tbody>' +
      '</table></div></div>';

    var search = document.getElementById('ordersSearch');
    if (search) {
      search.value = searchQ;
      search.addEventListener('input', function () {
        searchQ = search.value;
        paintRows();
      });
    }
    var exportBtn = document.getElementById('ordersExportCsv');
    if (exportBtn) {
      exportBtn.addEventListener('click', function () {
        if (!U.downloadCsv) return;
        U.downloadCsv(
          'zybar-orders.csv',
          filtered().map(function (o) {
            return {
              Order: orderNumber(o),
              Customer: o.customer_name || '',
              Email: o.customer_email || '',
              Country: o.country || '',
              Items: productLabel(o),
              Total: ((o.amount_total_cents || 0) / 100).toFixed(2),
              Shipping: o.shipping_method || '',
              PaymentMethod: o.payment_method || '',
              PaymentStatus: paymentStatus(o),
              Fulfillment: o.fulfillment_status || 'unfulfilled',
              Tracking: o.tracking_number || '',
              Created: o.created_at || ''
            };
          })
        );
      });
    }

    loadOrders().then(function (rows) {
      allOrders = rows;
      paintRows();
    });
  }

  function filtered() {
    var q = (searchQ || '').trim().toLowerCase();
    if (!q) return allOrders;
    return allOrders.filter(function (o) {
      return (
        String(o.stripe_session_id || '').toLowerCase().indexOf(q) !== -1 ||
        String(o.id || '').toLowerCase().indexOf(q) !== -1 ||
        String(o.customer_name || '').toLowerCase().indexOf(q) !== -1 ||
        String(o.customer_email || '').toLowerCase().indexOf(q) !== -1 ||
        String(o.tracking_number || '').toLowerCase().indexOf(q) !== -1 ||
        String(o.country || '').toLowerCase().indexOf(q) !== -1
      );
    });
  }

  function paintRows() {
    var tbody = document.getElementById('ordersTableBody');
    if (!tbody) return;
    var rows = filtered();
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="13" class="admin-cell-empty">No orders found.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map(function (o) {
        var pay = paymentStatus(o);
        var fulfill = o.fulfillment_status || 'unfulfilled';
        return (
          '<tr class="admin-row-clickable" data-order-id="' +
          escapeHtml(o.id) +
          '">' +
          '<td><code>' +
          escapeHtml(orderNumber(o)) +
          '</code></td>' +
          '<td>' +
          escapeHtml(o.customer_name || '—') +
          '</td>' +
          '<td>' +
          escapeHtml(o.customer_email || '—') +
          '</td>' +
          '<td>' +
          escapeHtml(o.country || '—') +
          '</td>' +
          '<td style="max-width:180px">' +
          escapeHtml(productLabel(o)) +
          '</td>' +
          '<td class="admin-cell-price">' +
          formatUsdCents(o.amount_total_cents) +
          '</td>' +
          '<td>' +
          shippingBadge(o) +
          '</td>' +
          '<td>' +
          escapeHtml(o.payment_method || 'Card') +
          '</td>' +
          '<td><span class="admin-badge ' +
          badgeClass(pay) +
          '">' +
          escapeHtml(pay) +
          '</span></td>' +
          '<td><span class="admin-badge ' +
          badgeClass(fulfill) +
          '">' +
          escapeHtml(fulfill) +
          '</span></td>' +
          '<td>' +
          escapeHtml(o.tracking_number || '—') +
          '</td>' +
          '<td>' +
          escapeHtml(formatDateTime(o.created_at)) +
          '</td>' +
          '<td><a class="admin-btn-view" href="' +
          escapeHtml(withFrom('#orders/' + o.id)) +
          '">View</a></td>' +
          '</tr>'
        );
      })
      .join('');

    tbody.querySelectorAll('[data-order-id]').forEach(function (tr) {
      tr.addEventListener('click', function (e) {
        if (e.target && e.target.closest && e.target.closest('a')) return;
        window.location.hash = withFrom(
          '#orders/' + tr.getAttribute('data-order-id')
        ).replace(/^#/, '');
      });
    });
  }

  function renderDetail(order) {
    if (!order) {
      container.innerHTML =
        '<p class="admin-error">Order not found.</p><p>' +
        backLink('orders', 'Orders') +
        '</p>';
      return;
    }

    // Billing is only stored on some orders. Never present the shipping address as billing.
    var billing = formatAddress([
      order.billing_address,
      order.billing_city,
      order.billing_state,
      order.billing_postcode,
      countryName(order.billing_country)
    ]);
    var isPaypal = /^paypal/i.test(order.stripe_session_id || '');
    var units = unitCount(order);
    var pay = paymentStatus(order);

    container.innerHTML =
      '<div class="admin-page-header">' +
      '<div>' +
      backLink('orders', 'Orders') +
      '<h2 class="admin-page-title">Order ' +
      escapeHtml(orderNumber(order)) +
      '</h2><p class="admin-muted order-placed">Placed ' +
      escapeHtml(formatDateTime(order.created_at)) +
      (order.test_mode ? ' <span class="admin-badge admin-badge-processing">Test order</span>' : '') +
      '</p></div>' +
      '<div class="admin-page-actions">' +
      '<a class="admin-btn-secondary" href="/receipt.html?id=' +
      encodeURIComponent(order.stripe_session_id || '') +
      '" target="_blank" rel="noopener">Receipt</a>' +
      '</div></div>' +
      '<div class="order-summary">' +
      summaryCell('Shipping', shippingBadge(order), isPriority(order) ? 'is-priority' : '') +
      summaryCell('Fulfillment', '<span id="orderSummaryStatus">' + escapeHtml(order.fulfillment_status || 'unfulfilled') + '</span>') +
      summaryCell('Ship to', escapeHtml(countryName(order.country) || 'Not recorded')) +
      summaryCell('Items', orderItems(order)[0].unrecorded ? 'Not recorded' : units + (units === 1 ? ' piece' : ' pieces')) +
      summaryCell('Payment', '<span class="admin-badge ' + badgeClass(pay) + '">' + escapeHtml(pay) + '</span>') +
      '</div>' +
      '<div class="admin-detail-grid order-detail-grid">' +
      section('Products', orderItems(order).map(itemHtml).join(''), 'admin-detail-card--wide') +
      section(
        'Ship To',
        '<address class="order-address">' +
          (addressLines(order).map(escapeHtml).join('<br>') || 'Not recorded') +
          '</address><dl class="admin-dl">' +
          row('Phone', order.customer_phone) +
          row('Email', order.customer_email) +
          row('Billing address', billing === '—' ? 'Not recorded' : billing) +
          '</dl><button type="button" class="admin-btn-secondary order-copy" id="orderCopyAddress">Copy address</button>'
      ) +
      section(
        'Payment',
        '<dl class="admin-dl order-prices" id="orderPriceRows">' +
          priceRows(order, null) +
          '</dl><dl class="admin-dl">' +
          row('Paid with', order.payment_method || (isPaypal ? 'PayPal' : 'Stripe')) +
          (order.refund_status && order.refund_status !== 'none' ? row('Refund', order.refund_status) : '') +
          '</dl><details class="order-refs"><summary>Payment reference IDs</summary><dl class="admin-dl">' +
          row(isPaypal ? 'PayPal reference' : 'Stripe session', order.stripe_session_id) +
          row('Payment intent', order.stripe_payment_intent) +
          '</dl></details>'
      ) +
      section(
        'Shipping & Tracking',
        '<div id="orderShipSteps">' +
          shipStepsHtml(order.fulfillment_status) +
          '</div>' +
          '<div class="ship-form">' +
          '<div class="admin-form-group"><label for="orderCarrier">Carrier</label>' +
          '<select id="orderCarrier">' +
          '<option value="">Select carrier</option>' +
          ['dhl', 'fedex', 'ups', 'usps', 'yunexpress', '4px', 'other']
            .map(function (id) {
              var label = id === '4px' ? '4PX' : id === 'yunexpress' ? 'YunExpress' : id.toUpperCase();
              if (id === 'fedex') label = 'FedEx';
              if (id === 'other') label = 'Other';
              return '<option value="' + id + '">' + label + '</option>';
            })
            .join('') +
          '</select></div>' +
          '<div class="admin-form-group"><label for="orderTracking">Tracking Number</label>' +
          '<input id="orderTracking" type="text" value="' +
          escapeHtml(order.tracking_number || '') +
          '" /></div>' +
          '<div class="admin-form-group"><label for="orderFulfillment">Fulfillment</label>' +
          '<select id="orderFulfillment">' +
          fulfillmentOptions(order.fulfillment_status) +
          '</select></div></div>' +
          '<label class="admin-check ship-notify">' +
          '<input id="orderNotify" type="checkbox" checked /> Email the customer' +
          '</label>' +
          '<div class="ship-actions">' +
          '<button type="button" class="admin-btn-primary" id="orderSaveBtn">Save &amp; notify</button>' +
          '<button type="button" class="admin-btn-secondary" id="orderResendBtn">Resend shipping email</button>' +
          '<button type="button" class="admin-btn-secondary" id="orderConfirmBtn">Send order confirmation</button>' +
          '</div>' +
          '<p id="orderSaveMsg" class="admin-muted"></p>' +
          '<p id="orderShippingNote" class="ship-log" hidden></p>',
        'admin-detail-card--wide'
      ) +
      section(
        'Internal Notes',
        '<textarea id="orderNotes" rows="4" placeholder="Private notes for your team…">' +
          escapeHtml(order.internal_notes || '') +
          '</textarea><p class="admin-muted">Saved together with Save &amp; notify above.</p>',
        'admin-detail-card--wide'
      ) +
      '<div id="customOrderSection" class="admin-card admin-detail-card" hidden><h3>Custom Order</h3><div id="customOrderBody"></div></div>' +
      '</div>';

    bindDetailExtras(order);
    loadCustomOrderSection(order);

    var saveBtn = document.getElementById('orderSaveBtn');
    var resendBtn = document.getElementById('orderResendBtn');
    var fulfillmentEl = document.getElementById('orderFulfillment');
    function syncResendLabel() {
      if (!resendBtn || !fulfillmentEl) return;
      resendBtn.textContent =
        fulfillmentEl.value === 'delivered' ? 'Resend delivery email' : 'Resend shipping email';
    }
    if (fulfillmentEl) {
      fulfillmentEl.addEventListener('change', function () {
        syncResendLabel();
        var steps = document.getElementById('orderShipSteps');
        if (steps) steps.innerHTML = shipStepsHtml(fulfillmentEl.value);
      });
    }
    syncResendLabel();
    function saveFulfillment(resend) {
      var msg = document.getElementById('orderSaveMsg');
      var tracking = (document.getElementById('orderTracking') || {}).value || '';
      var carrier = (document.getElementById('orderCarrier') || {}).value || '';
      var fulfillment = (document.getElementById('orderFulfillment') || {}).value || 'unfulfilled';
      var notes = (document.getElementById('orderNotes') || {}).value || '';
      var notify = document.getElementById('orderNotify');
      if (saveBtn) saveBtn.disabled = true;
      if (resendBtn) resendBtn.disabled = true;
      fetch('/api/admin/orders/' + encodeURIComponent(order.id) + '/fulfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracking_number: tracking,
          tracking_carrier: carrier,
          fulfillment_status: fulfillment,
          internal_notes: notes,
          notify: resend ? true : !!(notify && notify.checked),
          resend: !!resend
        })
      })
        .then(function (r) {
          return r.json().then(function (body) {
            return { ok: r.ok, body: body };
          });
        })
        .then(function (res) {
          if (saveBtn) saveBtn.disabled = false;
          if (resendBtn) resendBtn.disabled = false;
          if (!res.ok || !res.body || res.body.error) {
            if (msg) msg.textContent = (res.body && res.body.error) || 'Save failed.';
            return;
          }
          if (res.body.order && res.body.order.fulfillment_status) {
            var statusEl = document.getElementById('orderFulfillment');
            if (statusEl) statusEl.value = res.body.order.fulfillment_status;
            syncResendLabel();
            var summaryStatus = document.getElementById('orderSummaryStatus');
            if (summaryStatus) summaryStatus.textContent = res.body.order.fulfillment_status;
            var steps = document.getElementById('orderShipSteps');
            if (steps) steps.innerHTML = shipStepsHtml(statusEl.value);
          }
          var email = res.body.email || {};
          if (msg) msg.textContent = email.reason || 'Saved.';
          loadShippingNote(order);
        })
        .catch(function (err) {
          if (saveBtn) saveBtn.disabled = false;
          if (resendBtn) resendBtn.disabled = false;
          if (msg) msg.textContent = (err && err.message) || 'Save failed.';
        });
    }
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        saveFulfillment(false);
      });
    }
    if (resendBtn) {
      resendBtn.addEventListener('click', function () {
        saveFulfillment(true);
      });
    }
    var confirmBtn = document.getElementById('orderConfirmBtn');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', function () {
        var msg = document.getElementById('orderSaveMsg');
        if (!order.customer_email) {
          if (msg) msg.textContent = 'This order has no customer email.';
          return;
        }
        if (!window.confirm('Email an order confirmation to ' + order.customer_email + '?')) return;
        confirmBtn.disabled = true;
        if (msg) msg.textContent = 'Sending order confirmation...';
        fetch('/api/admin/orders/' + encodeURIComponent(order.id) + '/send-confirmation', { method: 'POST' })
          .then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (body) {
              return { ok: r.ok, body: body };
            });
          })
          .then(function (res) {
            if (!res.ok) throw new Error(res.body.error || 'Failed to send order confirmation.');
            if (msg) msg.textContent = (res.body.email && res.body.email.message) || 'Order confirmation sent.';
          })
          .catch(function (err) {
            if (msg) msg.textContent = err && err.message ? err.message : 'Failed to send order confirmation.';
          })
          .then(function () {
            confirmBtn.disabled = false;
          });
      });
    }
    loadShippingNote(order);
  }

  function loadCustomOrderSection(order) {
    var wrap = document.getElementById('customOrderSection');
    var body = document.getElementById('customOrderBody');
    if (!wrap || !body || !order || !order.stripe_session_id) return;
    fetch(
      '/api/admin/custom-orders?stripe_session_id=' + encodeURIComponent(order.stripe_session_id)
    )
      .then(function (r) {
        return r.ok ? r.json() : { orders: [] };
      })
      .then(function (data) {
        var rows = (data && data.orders) || [];
        if (!rows.length) return;
        wrap.hidden = false;
        body.innerHTML = rows
          .map(function (co) {
            var photos = Array.isArray(co.uploaded_photos) ? co.uploaded_photos : [];
            var photoHtml = photos
              .map(function (p) {
                var src = p && (p.url || p.preview);
                if (!src) return '';
                return (
                  '<a href="' +
                  escapeHtml(src) +
                  '" target="_blank" rel="noopener"><img src="' +
                  escapeHtml(src) +
                  '" alt="" class="admin-custom-photo" loading="lazy" /></a>'
                );
              })
              .join('');
            var statuses = [
              'pending_review',
              'designing',
              'waiting_for_approval',
              'approved',
              'producing',
              'quality_check',
              'shipped'
            ];
            var options = statuses
              .map(function (s) {
                return (
                  '<option value="' +
                  s +
                  '"' +
                  (co.design_status === s ? ' selected' : '') +
                  '>' +
                  s.replace(/_/g, ' ') +
                  '</option>'
                );
              })
              .join('');
            return (
              '<div class="admin-custom-order" data-custom-order-id="' +
              escapeHtml(co.id) +
              '">' +
              '<dl class="admin-dl">' +
              row('Vehicle', [co.vehicle_brand, co.vehicle_model, co.vehicle_year].filter(Boolean).join(' ')) +
              row('Custom Fee', '$' + Number(co.custom_design_fee_usd || 0).toFixed(2)) +
              row('Size', co.size) +
              row('Power', co.power_type) +
              '</dl>' +
              (co.special_requests
                ? '<p><strong>Lighting Preference</strong><br>' + escapeHtml(co.special_requests) + '</p>'
                : '') +
              (photoHtml ? '<div class="admin-custom-photos">' + photoHtml + '</div>' : '') +
              '<div class="admin-form-group"><label>Design Status</label>' +
              '<select class="admin-custom-status">' +
              options +
              '</select></div>' +
              '<button type="button" class="admin-btn-secondary admin-custom-save">Update Custom Order</button>' +
              '<p class="admin-muted admin-custom-msg"></p>' +
              '</div>'
            );
          })
          .join('');
        body.querySelectorAll('.admin-custom-save').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var block = btn.closest('.admin-custom-order');
            if (!block) return;
            var id = block.getAttribute('data-custom-order-id');
            var statusEl = block.querySelector('.admin-custom-status');
            var msgEl = block.querySelector('.admin-custom-msg');
            btn.disabled = true;
            fetch('/api/admin/custom-orders/' + encodeURIComponent(id), {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ designStatus: statusEl ? statusEl.value : '' })
            })
              .then(function (r) {
                return r.json();
              })
              .then(function (res) {
                btn.disabled = false;
                if (msgEl) msgEl.textContent = res.ok ? 'Custom order updated.' : res.error || 'Update failed.';
              })
              .catch(function (err) {
                btn.disabled = false;
                if (msgEl) msgEl.textContent = (err && err.message) || 'Update failed.';
              });
          });
        });
      })
      .catch(function () {});
  }

  function summaryCell(label, valueHtml, extraClass) {
    return (
      '<div class="order-summary-cell' +
      (extraClass ? ' ' + extraClass : '') +
      '"><span>' +
      label +
      '</span><strong>' +
      valueHtml +
      '</strong></div>'
    );
  }

  function section(title, body, extraClass) {
    return (
      '<div class="admin-card admin-detail-card' +
      (extraClass ? ' ' + extraClass : '') +
      '"><h3>' +
      title +
      '</h3>' +
      body +
      '</div>'
    );
  }

  function row(label, value) {
    return (
      '<div><dt>' +
      escapeHtml(label) +
      '</dt><dd>' +
      escapeHtml(value == null || value === '' ? '—' : value) +
      '</dd></div>'
    );
  }

  if (detailId) {
    container.innerHTML = '<div class="admin-loading">Loading order…</div>';
    loadOrder(detailId).then(renderDetail);
    return;
  }

  renderList();
};
