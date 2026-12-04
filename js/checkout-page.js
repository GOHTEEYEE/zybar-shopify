/**
 * Shopify Checkout structure — CARLIGHT CLUB custom layout + Stripe payment.
 */
(function () {
  "use strict";

  var IS_LUNEVA_CHECKOUT =
    typeof window !== "undefined" &&
    window.location &&
    String(window.location.pathname || "").indexOf("/luneva/") === 0;
  var PENDING_KEY = IS_LUNEVA_CHECKOUT
    ? "luneva.checkout.pending"
    : "zybar.checkout.pending";
  var CART_KEY = IS_LUNEVA_CHECKOUT ? "luneva.cart.items" : "zybar.cart.items";
  var LUNEVA_SHIPPING_USD = 0;
  var LUNEVA_SHIPPING_METHODS = [
    {
      code: "standard",
      label: "Standard Shipping",
      description: "7–10 business days",
      priceUsd: LUNEVA_SHIPPING_USD
    }
  ];
  var ANIM_MS = 200;
  var DEVTEST_CODE = "DEVTEST99";
  var DEVTEST_PERCENT = 99;
  var shippingRefreshTimer = null;
  var emailDiscountTimer = null;

  var state = {
    subtotal: 0,
    shipping: 0,
    tax: 0,
    discount: 0,
    discountCode: "",
    discountPercent: 0,
    lunevaAddressReady: false,
    total: 0,
    displayItems: [],
    clientSecret: "",
    stripeCheckout: null,
    embeddedCheckout: null,
    paymentMode: "custom",
    returnUrl: "",
    pending: null,
    mountToken: 0,
    /** Cached Stripe session results by shipping method for instant swaps. */
    sessionByShipping: {},
    sessionFetchByShipping: {},
    /** True when the active Stripe session was created with customer_email set. */
    sessionCustomerEmailSet: false,
    /** Payment Element has emitted ready for the current mount. */
    paymentElementReady: false,
    paymentElementReadyWaiters: [],
    /** Hidden internal test code from ?code=DEVTEST99 (not shown as a promo field). */
    requestedDevtestCode: "",
    customerEmail: ""
  };

  function getConfig() {
    return window.ZYBAR_STRIPE_CONFIG || {};
  }

  function getPricing() {
    return window.ZYBAR && window.ZYBAR.Pricing ? window.ZYBAR.Pricing : null;
  }

  function getPricingSummary() {
    return window.ZYBAR && window.ZYBAR.PricingSummary ? window.ZYBAR.PricingSummary : null;
  }

  function isWelcomeCode(code) {
    var summary = getPricingSummary();
    if (!summary || !code) return false;
    return String(code).toLowerCase() === String(summary.WELCOME_CODE).toLowerCase();
  }

  function isDevtestCode(code) {
    return String(code || "").trim().toUpperCase() === DEVTEST_CODE;
  }

  function readRequestedDevtestCode() {
    try {
      var params = new URLSearchParams(window.location.search || "");
      var fromQuery = String(params.get("code") || params.get("discount") || "").trim();
      if (isDevtestCode(fromQuery)) return DEVTEST_CODE;
      var stored = String(window.sessionStorage.getItem("zybar.devtest.code") || "").trim();
      if (isDevtestCode(stored)) return DEVTEST_CODE;
    } catch (_) {}
    return "";
  }

  function persistRequestedDevtestCode(code) {
    if (!isDevtestCode(code)) return;
    try {
      window.sessionStorage.setItem("zybar.devtest.code", DEVTEST_CODE);
    } catch (_) {}
  }

  function applyDiscountFromSessionResult(result) {
    var payload = result && result.data && result.data.appliedDiscount;
    if (payload && payload.code) {
      state.discountCode = String(payload.code);
      state.discountPercent = Number(payload.percentOff) || 0;
      state.discount =
        typeof payload.amountUSD === "number"
          ? payload.amountUSD
          : Number(payload.amountUSD) || 0;
      if (state.pending) {
        state.pending.discountCode = state.discountCode;
      }
      return;
    }
    if (state.requestedDevtestCode) {
      // Server silently ignored an unauthorized / incomplete DEVTEST attempt.
      if (isDevtestCode(state.discountCode)) {
        state.discountCode = "";
        state.discountPercent = 0;
        state.discount = 0;
        if (state.pending) delete state.pending.discountCode;
      }
    } else if (
      IS_LUNEVA_CHECKOUT &&
      String(state.discountCode || "").toUpperCase() === "LUNEVA5"
    ) {
      var member = window.ZYBAR && window.ZYBAR.MemberPricing;
      if (!(member && member.isActive())) {
        state.discountCode = "";
        state.discountPercent = 0;
        state.discount = 0;
        if (state.pending) delete state.pending.discountCode;
      }
    }
  }

  function applySessionFlagsFromResult(result) {
    var data = result && result.data;
    state.sessionCustomerEmailSet = !!(data && data.customerEmailSet);
  }

  function sessionHasServerCustomerEmail() {
    return !!state.sessionCustomerEmailSet;
  }

  function resetPaymentElementReady() {
    state.paymentElementReady = false;
    state.paymentElementReadyWaiters = [];
  }

  function markPaymentElementReady() {
    state.paymentElementReady = true;
    var waiters = state.paymentElementReadyWaiters.slice();
    state.paymentElementReadyWaiters = [];
    waiters.forEach(function (resolve) {
      try {
        resolve();
      } catch (_) {}
    });
    var payBtn = document.getElementById("checkout-pay-btn");
    if (payBtn && state.paymentMode === "custom" && !document.documentElement.classList.contains("checkout-updating-total")) {
      payBtn.disabled = false;
    }
  }

  /**
   * Basil requires Payment Element mounted + ready before confirm().
   * Resolves immediately if already ready; otherwise waits for the ready event.
   */
  function waitForPaymentElementReady(timeoutMs) {
    if (state.paymentMode === "embedded") return Promise.resolve();
    if (state.paymentElementReady && state.stripeCheckout) return Promise.resolve();
    var limit = typeof timeoutMs === "number" ? timeoutMs : 20000;
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(
          new Error(
            "Payment form is still loading. Please wait a moment and try again."
          )
        );
      }, limit);
      state.paymentElementReadyWaiters.push(function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      if (state.paymentElementReady) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
  }

  function setPayButtonBusy(isBusy, label) {
    var payBtn = document.getElementById("checkout-pay-btn");
    if (!payBtn) return;
    if (isBusy) {
      payBtn.disabled = true;
      if (label) payBtn.textContent = label;
      return;
    }
    payBtn.textContent = label || "Complete Secure Order";
    payBtn.disabled = !(state.paymentElementReady || state.paymentMode === "embedded");
  }

  function computeDevtestDiscountUSD(subtotal, shipping, tax) {
    var base =
      (Number(subtotal) || 0) + (Number(shipping) || 0) + (Number(tax) || 0);
    return Math.round(base * (DEVTEST_PERCENT / 100) * 100) / 100;
  }

  function formatUsd(amount) {
    var pricing = getPricing();
    if (pricing) return pricing.formatUsd(amount);
    var n = Number(amount);
    if (!Number.isFinite(n)) return "$0.00";
    return "$" + n.toFixed(2);
  }

  /** Luxury total display: US$184 or US$184.50 */
  function formatUsdLuxury(amount) {
    if (IS_LUNEVA_CHECKOUT && window.LunevaCurrency) {
      return window.LunevaCurrency.formatLuxury(amount);
    }
    var n = Number(amount);
    if (!Number.isFinite(n)) return "US$0";
    var rounded = Math.round(n * 100) / 100;
    if (rounded % 1 === 0) return "US$" + String(Math.round(rounded));
    return "US$" + rounded.toFixed(2);
  }

  function formatShippingDisplay(amount) {
    var n = Number(amount);
    if (IS_LUNEVA_CHECKOUT && Number.isFinite(n) && n <= 0) return "FREE";
    return formatUsdLuxury(amount);
  }

  function getLunevaShippingAmount() {
    if (IS_LUNEVA_CHECKOUT && window.LunevaCurrency) {
      return window.LunevaCurrency.shippingPrice();
    }
    return LUNEVA_SHIPPING_USD;
  }

  function lunevaHasDeliveryAddress() {
    if (!IS_LUNEVA_CHECKOUT) return true;
    function fieldValue(id) {
      var el = document.getElementById(id);
      return el ? String(el.value || "").trim() : "";
    }
    var country =
      (window.ZYBAR &&
        window.ZYBAR.CountrySelector &&
        typeof window.ZYBAR.CountrySelector.getValue === "function" &&
        window.ZYBAR.CountrySelector.getValue()) ||
      fieldValue("checkout-country");
    return !!(
      fieldValue("checkout-address") &&
      fieldValue("checkout-city") &&
      fieldValue("checkout-postcode") &&
      fieldValue("checkout-first-name") &&
      fieldValue("checkout-last-name") &&
      country
    );
  }

  function getEffectiveLunevaShippingUsd() {
    if (!IS_LUNEVA_CHECKOUT) return getLunevaShippingAmount();
    return lunevaHasDeliveryAddress() ? getLunevaShippingAmount() : 0;
  }

  function getLunevaShippingAmountOverrideForSession() {
    if (!IS_LUNEVA_CHECKOUT) return undefined;
    return lunevaHasDeliveryAddress() ? getLunevaShippingAmount() : 0;
  }

  function refreshLunevaPendingPrices(pending) {
    if (!IS_LUNEVA_CHECKOUT || !pending || !window.LunevaCurrency) return pending;
    var cur = window.LunevaCurrency;
    if (Array.isArray(pending.displayItems)) {
      pending.displayItems = pending.displayItems.map(function (item) {
        var copy = Object.assign({}, item);
        copy.unitPriceUSD = cur.kitPrice(copy.size);
        var compare = cur.comparePrice(copy.size);
        copy.compareAtUnitUSD = compare > 0 ? compare : 0;
        return copy;
      });
    }
    if (Array.isArray(pending.lineItems)) {
      pending.lineItems = pending.lineItems.map(function (item) {
        var copy = Object.assign({}, item);
        copy.unitAmountUSD = cur.kitPrice(copy.size);
        return copy;
      });
    }
    pending.country = cur.getCountry();
    return pending;
  }

  function getEffectiveShippingMethods() {
    if (IS_LUNEVA_CHECKOUT) {
      return [
        {
          code: "standard",
          label: "Standard Shipping",
          description: "7–10 business days",
          priceUsd: getLunevaShippingAmount()
        }
      ];
    }
    var pricing = getPricing();
    if (!pricing || typeof pricing.getShippingMethods !== "function") return [];
    return pricing.getShippingMethods();
  }

  function getEffectiveShippingCostUSD(code) {
    if (IS_LUNEVA_CHECKOUT) return getLunevaShippingAmount();
    var pricing = getPricing();
    return pricing ? pricing.getShippingCostUSD(code) : 0;
  }

  function formatDeliveryRange(shippingMethod) {
    var method = String(
      shippingMethod || (IS_LUNEVA_CHECKOUT ? "standard" : "priority")
    ).toLowerCase();
    var isPriority =
      method.indexOf("express") !== -1 || method.indexOf("priority") !== -1;
    var summary = getPricingSummary();
    var label = IS_LUNEVA_CHECKOUT ? "7–10 Business Days" : "7–14 Business Days";
    if (summary && typeof summary.estimateDeliveryRange === "function") {
      label = summary.estimateDeliveryRange(method).label;
    }
    return {
      isPriority: isPriority,
      windowLabel: label
    };
  }

  function renderDeliveryEstimate() {
    var el = document.getElementById("checkout-delivery-estimate");
    if (!el) return;
    if (IS_LUNEVA_CHECKOUT) {
      el.innerHTML = "";
      return;
    }
    var info = formatDeliveryRange(getSelectedShippingMethod());
    var meta = info.isPriority
      ? "Priority Processing<br>Tracked Shipping Included<br>Worldwide Shipping"
      : "Tracked Shipping Included<br>Worldwide Shipping";
    el.innerHTML =
      '<p class="checkout-delivery-label">Estimated Delivery</p>' +
      '<p class="checkout-delivery-dates">' +
      escapeHtml(info.windowLabel) +
      "</p>" +
      '<p class="checkout-delivery-meta">' +
      meta +
      "</p>";
  }

  function formatShippingUsd(amount) {
    var pricing = getPricing();
    if (pricing && typeof pricing.formatShippingUsd === "function") {
      return pricing.formatShippingUsd(amount);
    }
    var n = Number(amount);
    if (!Number.isFinite(n)) return "$0";
    if (n % 1 === 0) return "$" + String(Math.round(n));
    return formatUsd(n);
  }

  function getSelectedShippingMethod() {
    var checked = document.querySelector('input[name="shippingMethod"]:checked');
    if (checked && checked.value) return checked.value;
    var pricing = getPricing();
    return pricing ? pricing.readShippingMethod() : "standard";
  }

  function setShippingRadio(method) {
    var pricing = getPricing();
    var normalized = pricing ? pricing.normalizeShippingMethod(method) : method || "standard";
    document.querySelectorAll('input[name="shippingMethod"]').forEach(function (radio) {
      radio.checked = radio.value === normalized;
    });
    syncShippingCardStates();
    updateShippingPriceLabels();
  }

  function syncShippingCardStates() {
    document.querySelectorAll(".checkout-shipping-option").forEach(function (card) {
      var radio = card.querySelector('input[name="shippingMethod"]');
      var selected = !!(radio && radio.checked);
      card.classList.toggle("is-selected", selected);
      card.setAttribute("tabindex", selected ? "0" : "-1");
    });
  }

  function persistShippingSelection(method) {
    var pricing = getPricing();
    var normalized = pricing ? pricing.normalizeShippingMethod(method) : method || "standard";
    if (pricing) pricing.writeShippingMethod(normalized);
    var cartApi = window.ZYBAR && window.ZYBAR.Cart;
    if (cartApi && typeof cartApi.writeShippingMethod === "function") {
      cartApi.writeShippingMethod(normalized);
    }
    if (state.pending) {
      state.pending.shippingMethod = normalized;
      try {
        window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(state.pending));
      } catch (_) {}
    }
  }

  function parseMoney(text) {
    var n = parseFloat(String(text || "").replace(/[^0-9.-]/g, ""));
    return Number.isFinite(n) ? n : 0;
  }

  function moneyEase(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function animateMoney(el, from, to, duration) {
    if (!el) return;
    var isGrand =
      el.getAttribute("data-total") === "grand" || el.id === "checkout-mobile-total";
    var format = isGrand ? formatUsdLuxury : formatUsd;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.textContent = format(to);
      el.setAttribute("data-value", String(to));
      return;
    }
    el.classList.add("is-updating");
    var start = performance.now();
    function frame(now) {
      var t = Math.min(1, (now - start) / (duration || ANIM_MS));
      var val = from + (to - from) * moneyEase(t);
      el.textContent = format(val);
      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        el.textContent = format(to);
        el.setAttribute("data-value", String(to));
        el.classList.remove("is-updating");
      }
    }
    requestAnimationFrame(frame);
  }

  function animateMoneyEl(el, to) {
    if (!el) return;
    var from = parseFloat(el.getAttribute("data-value") || "0");
    if (!Number.isFinite(from)) from = parseMoney(el.textContent);
    animateMoney(el, from, to, ANIM_MS);
  }

  function animateCheckoutTotals() {
    document.querySelectorAll('[data-total="shipping"]').forEach(function (el) {
      animateMoneyEl(el, state.shipping);
    });
    document.querySelectorAll('[data-total="grand"]').forEach(function (el) {
      animateMoneyEl(el, state.total);
    });
    var mobileTotal = document.getElementById("checkout-mobile-total");
    if (mobileTotal) animateMoneyEl(mobileTotal, state.total);
  }

  function updateShippingPriceLabels() {
    document.querySelectorAll("[data-shipping-price]").forEach(function (el) {
      var option = el.closest(".checkout-shipping-option");
      var radio = option ? option.querySelector('input[name="shippingMethod"]') : null;
      if (!radio) return;
      var cost = getEffectiveShippingCostUSD(radio.value);
      el.textContent = formatShippingDisplay(cost);
    });
  }

  function shippingIconSvg(code) {
    if (String(code).indexOf("priority") !== -1 || String(code).indexOf("express") !== -1) {
      return (
        '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
        '<path d="M13 2L4 14h7l-1 8 10-14h-7l1-6z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
        "</svg>"
      );
    }
    return (
      '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3 7h11v10H3V7zm11 3h4l3 3v4h-7V10z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
      '<circle cx="7" cy="18" r="1.6" stroke="currentColor" stroke-width="1.5"/>' +
      '<circle cx="17" cy="18" r="1.6" stroke="currentColor" stroke-width="1.5"/>' +
      "</svg>"
    );
  }

  function shippingPerksHtml(code) {
    var isPriority =
      String(code).indexOf("priority") !== -1 || String(code).indexOf("express") !== -1;
    if (isPriority) {
      return (
        '<ul class="checkout-shipping-perks">' +
        "<li>Tracked Shipping</li>" +
        "<li>Priority Processing</li>" +
        "<li>Worldwide Shipping</li>" +
        "</ul>"
      );
    }
    return (
      '<ul class="checkout-shipping-perks">' +
      "<li>Tracked Shipping</li>" +
      "<li>Worldwide Shipping</li>" +
      "</ul>"
    );
  }

  function lunevaShippingOptionHtml(method, selected, code, price, days) {
    var summary = getPricingSummary();
    var arrival = "";
    if (summary && typeof summary.estimateDeliveryRange === "function") {
      arrival = summary.estimateDeliveryRange(code).label;
    }
    var label = escapeHtml(method.label || code);
    var daysText = escapeHtml(days);
    return (
      '<label class="checkout-shipping-option checkout-shipping-option--compact' +
      (selected ? " is-selected" : "") +
      '" data-shipping-option="' +
      escapeHtml(code) +
      '" tabindex="' +
      (selected ? "0" : "-1") +
      '">' +
      '<input type="radio" name="shippingMethod" value="' +
      escapeHtml(code) +
      '" class="checkout-shipping-input"' +
      (selected ? " checked" : "") +
      " />" +
      '<span class="checkout-shipping-compact-row">' +
      '<span class="checkout-shipping-compact-label">' +
      label +
      ' <span class="checkout-shipping-compact-days">(' +
      daysText +
      ")</span></span>" +
      '<span class="checkout-shipping-compact-price" data-shipping-price="' +
      escapeHtml(code) +
      '">' +
      formatShippingDisplay(price) +
      "</span></span>" +
      (arrival
        ? '<span class="checkout-shipping-arrival">Estimated arrival ' +
          escapeHtml(arrival) +
          "</span>"
        : "") +
      "</label>"
    );
  }

  function renderShippingOptionsFromCatalog() {
    var container = document.getElementById("checkout-shipping-options");
    if (!container) return;
    var pricing = getPricing();
    if (!IS_LUNEVA_CHECKOUT && (!pricing || typeof pricing.getShippingMethods !== "function")) return;

    if (IS_LUNEVA_CHECKOUT && !lunevaHasDeliveryAddress()) {
      container.innerHTML =
        '<p class="checkout-shipping-empty">Enter your shipping address to view available shipping methods.</p>';
      var estimateSection = document.getElementById("checkout-estimate-section");
      if (estimateSection) estimateSection.hidden = true;
      return;
    }

    var methods = getEffectiveShippingMethods();
    if (!methods.length) {
      container.innerHTML = '<p class="checkout-shipping-empty">Loading delivery options…</p>';
      return;
    }

    // CRO: Priority is the default delivery experience (+$5, higher AOV).
    var preferred = IS_LUNEVA_CHECKOUT ? "standard" : "priority";
    var hasPreferred = methods.some(function (m) {
      return m && m.code === preferred;
    });
    var selectedCode = hasPreferred ? preferred : methods[0] && methods[0].code;

    // Keep an in-session choice if the customer already switched on this page.
    if (
      state.pending &&
      state.pending._shippingChosen &&
      state.pending.shippingMethod &&
      methods.some(function (m) {
        return m && m.code === state.pending.shippingMethod;
      })
    ) {
      selectedCode = state.pending.shippingMethod;
    }

    container.innerHTML = methods
      .map(function (method) {
        if (!method || !method.code) return "";
        var code = method.code;
        var selected = code === selectedCode;
        var price =
          typeof method.priceUsd === "number" && Number.isFinite(method.priceUsd)
            ? method.priceUsd
            : getEffectiveShippingCostUSD(code);
        var isPriority =
          !IS_LUNEVA_CHECKOUT &&
          (code.indexOf("priority") !== -1 || code.indexOf("express") !== -1);
        var days =
          method.description ||
          (IS_LUNEVA_CHECKOUT
            ? "7–10 business days"
            : isPriority
              ? "7–14 Business Days"
              : "14–18 Business Days");
        days = String(days)
          .replace(/^Estimated delivery:\s*/i, "")
          .trim();
        var badge = isPriority
          ? '<span class="checkout-shipping-badge">Most Popular</span>'
          : "";

        if (IS_LUNEVA_CHECKOUT) {
          return lunevaShippingOptionHtml(method, selected, code, price, days);
        }

        return (
          '<label class="checkout-shipping-option' +
          (selected ? " is-selected" : "") +
          '" data-shipping-option="' +
          escapeHtml(code) +
          '" tabindex="' +
          (selected ? "0" : "-1") +
          '">' +
          badge +
          '<input type="radio" name="shippingMethod" value="' +
          escapeHtml(code) +
          '" class="checkout-shipping-input"' +
          (selected ? " checked" : "") +
          " />" +
          '<span class="checkout-shipping-icon">' +
          shippingIconSvg(code) +
          "</span>" +
          '<span class="checkout-shipping-option-body">' +
          '<span class="checkout-shipping-option-name">' +
          escapeHtml(method.label || code) +
          "</span>" +
          '<span class="checkout-shipping-option-meta">' +
          escapeHtml(days) +
          "</span>" +
          shippingPerksHtml(code) +
          "</span>" +
          '<span class="checkout-shipping-option-price" data-shipping-price="' +
          escapeHtml(code) +
          '">' +
          formatUsdLuxury(price) +
          "</span>" +
          "</label>"
        );
      })
      .join("");

    if (selectedCode) {
      persistShippingSelection(selectedCode);
      if (state.pending) state.pending.shippingMethod = selectedCode;
    }
  }

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function readPendingCheckout() {
    try {
      var raw = window.sessionStorage.getItem(PENDING_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.lineItems) || !parsed.lineItems.length) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function clearPendingCheckout() {
    try {
      window.sessionStorage.removeItem(PENDING_KEY);
    } catch (_) {}
    if (IS_LUNEVA_CHECKOUT) {
      try {
        window.localStorage.setItem(CART_KEY, "[]");
        window.dispatchEvent(new Event("luneva:cart-updated"));
      } catch (_) {}
    }
  }

  function getCartCount() {
    try {
      var raw = window.localStorage.getItem(CART_KEY);
      if (!raw) return 0;
      var items = JSON.parse(raw);
      if (!Array.isArray(items)) return 0;
      return items.reduce(function (sum, item) {
        var q = Number(item && item.quantity);
        return sum + (Number.isFinite(q) && q > 0 ? q : 0);
      }, 0);
    } catch (_) {
      return 0;
    }
  }

  function splitProductTitle(name) {
    var raw = String(name || "").trim();
    if (!raw) return { title: "Product", subtitle: "LED Wall Art" };
    var parts = raw.split(/\s*[-–—]\s*/);
    if (parts.length >= 2) {
      return { title: parts[0].trim(), subtitle: parts.slice(1).join(" – ") };
    }
    return { title: raw, subtitle: "LED Wall Art" };
  }

  /**
   * Thumb fallback: .webp -> .jpg -> -on.webp. Lives here because the
   * checkout page does not load stripe-checkout.js (no ZYBAR.Cart).
   */
  function checkoutThumbError(img) {
    if (!img) return;
    var step = Number(img.getAttribute("data-fallback-step") || "0");
    var src = String(img.getAttribute("src") || "");
    var next = "";
    if (step === 0 && /\.webp$/i.test(src)) {
      next = src.replace(/\.webp$/i, ".jpg");
    } else if (step <= 1) {
      next = src.replace(/-(\d+)(?:-on)?\.(webp|jpe?g|png)$/i, "-$1-on.webp");
      if (next === src) next = "";
    }
    img.setAttribute("data-fallback-step", String(step + 1));
    if (next && next !== src) {
      img.src = next;
      return;
    }
    img.onerror = null;
  }

  function resolveLineItemImageUrl(item) {
    var url = String((item && item.imageUrl) || "").trim();
    if (url.indexOf("/luneva/assets/") === 0) return url;
    var slug = String((item && (item.slug || item.productSlug)) || "");
    if (slug.indexOf("luneva-") === 0) {
      return "/luneva/assets/" + slug.replace(/^luneva-/, "") + "/hero.png";
    }
    if (url) return url;
    return slug ? "/Image/" + slug + "-1.webp" : "";
  }
  window.ZYBAR = window.ZYBAR || {};
  window.ZYBAR.CheckoutThumbError = checkoutThumbError;

  function buildLineItemHtml(item) {
    var qty = Number(item.quantity);
    var safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
    var unit = Number(item.unitPriceUSD);
    var safeUnit = Number.isFinite(unit) && unit >= 0 ? unit : 0;
    var lineTotal = safeQty * safeUnit;
    var imageUrl = resolveLineItemImageUrl(item);
    var titles = splitProductTitle(item.name);
    var sizePart = item.sizeLabel || item.size || "";
    var powerPart = item.powerTypeLabel || "";
    var metaLines = [];
    if (sizePart) metaLines.push(escapeHtml(sizePart));
    if (powerPart) metaLines.push(escapeHtml(powerPart));
    if (!metaLines.length && titles.subtitle) metaLines.push(escapeHtml(titles.subtitle));

    var customHtml = "";
    if (item.productType === "custom" || (item.customConfig && typeof item.customConfig === "object")) {
      var cfg = item.customConfig || {};
      var vehicle = [cfg.vehicleBrand, cfg.vehicleModel, cfg.vehicleYear].filter(Boolean).join(" ");
      if (vehicle) metaLines.push("Vehicle: " + escapeHtml(vehicle));
      if (cfg.specialRequests) metaLines.push("Lighting: " + escapeHtml(cfg.specialRequests));
      var fee = Number(item.customDesignFeeUSD);
      if (Number.isFinite(fee) && fee > 0) {
        metaLines.push("Custom Design Fee: +" + formatUsdLuxury(fee));
      }
      var photos = Array.isArray(cfg.photos) ? cfg.photos : [];
      if (photos.length) {
        customHtml =
          '<div class="checkout-line-custom-photos">' +
          photos
            .slice(0, 4)
            .map(function (photo) {
              var src = photo && (photo.url || photo.preview);
              if (!src) return "";
              return '<img src="' + escapeHtml(src) + '" alt="" width="40" height="40" loading="lazy" />';
            })
            .join("") +
          (photos.length > 4 ? '<span class="checkout-line-custom-more">+' + (photos.length - 4) + "</span>" : "") +
          "</div>";
      }
    }

    return [
      '<article class="checkout-line-item">',
      '<div class="checkout-line-thumb-wrap">',
      '<img class="checkout-line-thumb" src="' +
        escapeHtml(imageUrl) +
        '" alt="" width="72" height="72" loading="eager" onerror="if(window.ZYBAR&amp;&amp;ZYBAR.CheckoutThumbError)ZYBAR.CheckoutThumbError(this)" />',
      '<span class="checkout-line-qty" aria-label="Quantity">' + safeQty + "</span>",
      "</div>",
      '<div class="checkout-line-details">',
      '<p class="checkout-line-name">' + escapeHtml(titles.title) + "</p>",
      '<p class="checkout-line-variant">' +
      metaLines.join("<br>") +
      (safeQty > 1 ? "<br>Qty " + safeQty : "<br>Qty 1") +
      "</p>" +
      customHtml +
      "</div>",
      '<p class="checkout-line-price">' + buildLineItemPriceHtml(item, lineTotal, safeUnit, safeQty) + "</p>",
      "</article>"
    ].join("");
  }

  function calcTotals(displayItems) {
    var pricing = getPricing();
    var shippingMethod = getSelectedShippingMethod();
    if (pricing) {
      var provisional = pricing.calculateOrderTotals({
        items: displayItems || [],
        shippingMethod: shippingMethod,
        taxUSD: state.tax,
        discountUSD: 0
      });
      if (IS_LUNEVA_CHECKOUT) {
        provisional.shipping = getEffectiveLunevaShippingUsd();
      }
      var discountUSD = state.discount;
      if (isDevtestCode(state.discountCode) || state.discountPercent === DEVTEST_PERCENT) {
        discountUSD = computeDevtestDiscountUSD(
          provisional.subtotal,
          provisional.shipping,
          provisional.tax
        );
      }
      var order = pricing.calculateOrderTotals({
        items: displayItems || [],
        shippingMethod: shippingMethod,
        taxUSD: state.tax,
        discountUSD: discountUSD
      });
      state.subtotal = order.subtotal;
      state.shipping = IS_LUNEVA_CHECKOUT
        ? getEffectiveLunevaShippingUsd()
        : order.shipping;
      state.tax = order.tax;
      state.discount = order.discount;
      state.total = Math.max(
        0,
        state.subtotal + state.shipping + state.tax - state.discount
      );
      return state;
    }

    var subtotal = 0;
    (displayItems || []).forEach(function (item) {
      var qty = Number(item.quantity);
      var safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
      var unit = Number(item.unitPriceUSD);
      var safeUnit = Number.isFinite(unit) && unit >= 0 ? unit : 0;
      subtotal += safeQty * safeUnit;
    });
    state.subtotal = subtotal;
    state.shipping = 0;
    state.tax = 0;
    if (isDevtestCode(state.discountCode)) {
      state.discount = computeDevtestDiscountUSD(state.subtotal, state.shipping, state.tax);
    }
    state.total = Math.max(0, subtotal + state.shipping + state.tax - state.discount);
    return state;
  }

  function calcLaunchSavings() {
    if (IS_LUNEVA_CHECKOUT) {
      var savings = 0;
      (state.displayItems || []).forEach(function (item) {
        var qty = Number(item.quantity);
        var safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
        var unit = Number(item.unitPriceUSD);
        var compare = Number(item.compareAtUnitUSD);
        if (!Number.isFinite(compare) || compare <= 0) {
          var pricing = getPricing();
          if (pricing && typeof pricing.calculateProductCompareAtPrice === "function") {
            compare = pricing.calculateProductCompareAtPrice({
              slug: item.slug || item.productSlug,
              productSlug: item.slug || item.productSlug,
              size: item.size,
              powerType: item.powerType
            });
          }
        }
        if (Number.isFinite(compare) && compare > unit) {
          savings += (compare - unit) * safeQty;
        }
      });
      return Math.round(savings * 100) / 100;
    }
    var summary = getPricingSummary();
    if (!summary) return 0;
    var breakdown = summary.computeCartBreakdown(state.displayItems);
    return breakdown.launchSavings || 0;
  }

  function calcCompareSubtotal(displayItems) {
    if (!IS_LUNEVA_CHECKOUT) return 0;
    var total = 0;
    (displayItems || state.displayItems || []).forEach(function (item) {
      var qty = Number(item.quantity);
      var safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
      var unit = Number(item.unitPriceUSD);
      var safeUnit = Number.isFinite(unit) && unit >= 0 ? unit : 0;
      var compare = Number(item.compareAtUnitUSD);
      if (!Number.isFinite(compare) || compare <= 0) {
        var pricing = getPricing();
        if (pricing && typeof pricing.calculateProductCompareAtPrice === "function") {
          compare = pricing.calculateProductCompareAtPrice({
            slug: item.slug || item.productSlug,
            productSlug: item.slug || item.productSlug,
            size: item.size,
            powerType: item.powerType
          });
        }
      }
      if (Number.isFinite(compare) && compare > safeUnit) {
        total += compare * safeQty;
      } else {
        total += safeUnit * safeQty;
      }
    });
    return Math.round(total * 100) / 100;
  }

  function buildLineItemPriceHtml(item, lineTotal, safeUnit, safeQty) {
    var compareUnit = Number(item.compareAtUnitUSD);
    if (!Number.isFinite(compareUnit) || compareUnit <= 0) {
      var pricing = getPricing();
      if (pricing && typeof pricing.calculateProductCompareAtPrice === "function") {
        compareUnit = pricing.calculateProductCompareAtPrice({
          slug: item.slug || item.productSlug,
          productSlug: item.slug || item.productSlug,
          size: item.size,
          powerType: item.powerType
        });
      }
    }
    if (IS_LUNEVA_CHECKOUT && Number.isFinite(compareUnit) && compareUnit > safeUnit) {
      return (
        '<span class="checkout-line-compare">' +
        formatUsdLuxury(compareUnit * safeQty) +
        '</span><span class="checkout-line-sale">' +
        formatUsdLuxury(lineTotal) +
        "</span>"
      );
    }
    return formatUsdLuxury(lineTotal);
  }

  function renderTotalsHtml() {
    var taxRow =
      state.tax > 0
        ? '<div class="checkout-total-row"><span>Taxes</span><span>' +
          formatUsdLuxury(state.tax) +
          "</span></div>"
        : "";

    var member = window.ZYBAR && window.ZYBAR.MemberPricing;
    var discountLabel = isDevtestCode(state.discountCode)
      ? "Internal Test Discount"
      : IS_LUNEVA_CHECKOUT && String(state.discountCode || "").toUpperCase() === "LUNEVA5"
        ? "Welcome savings (15% off)"
        : (member && member.isActive()) || isWelcomeCode(state.discountCode)
          ? "Member Savings"
          : "Savings";
    var launchSavings = calcLaunchSavings();
    var compareSubtotal = IS_LUNEVA_CHECKOUT ? calcCompareSubtotal() : 0;
    var useCompareBreakdown =
      IS_LUNEVA_CHECKOUT &&
      launchSavings > 0.009 &&
      compareSubtotal > state.subtotal + 0.009;
    var subtotalDisplay = useCompareBreakdown ? compareSubtotal : state.subtotal;
    var totalSavings = Math.round((launchSavings + state.discount) * 100) / 100;
    var savingsLabel = IS_LUNEVA_CHECKOUT ? "You save" : "You Saved Today";

    var rows = [
      '<div class="checkout-total-row"><span>Subtotal</span><span class="checkout-money" data-total="subtotal" data-value="' +
        subtotalDisplay +
        '">' +
        formatUsdLuxury(subtotalDisplay) +
        "</span></div>"
    ];

    if (useCompareBreakdown) {
      rows.push(
        '<div class="checkout-total-row checkout-total-row--discount"><span>Sale savings</span><span>\u2212' +
          formatUsdLuxury(launchSavings) +
          "</span></div>"
      );
    }

    rows.push(taxRow);

    if (IS_LUNEVA_CHECKOUT && !lunevaHasDeliveryAddress()) {
      rows.push(
        '<div class="checkout-total-row checkout-total-row--shipping-pending"><span>Shipping</span><span class="checkout-shipping-pending">Enter shipping address</span></div>'
      );
    } else {
      rows.push(
        '<div class="checkout-total-row"><span>Shipping</span><span class="checkout-money" data-total="shipping" data-value="' +
          state.shipping +
          '">' +
          formatShippingDisplay(state.shipping) +
          "</span></div>"
      );
    }

    if (state.discount > 0) {
      rows.push(
        '<div class="checkout-total-row checkout-total-row--discount"><span>' +
          escapeHtml(discountLabel) +
          "</span><span>\u2212" +
          formatUsdLuxury(state.discount) +
          "</span></div>"
      );
    }

    if (!useCompareBreakdown && totalSavings > 0) {
      rows.push(
        '<div class="checkout-total-row checkout-total-row--savings"><span>' +
          escapeHtml(savingsLabel) +
          "</span><span>" +
          formatUsdLuxury(totalSavings) +
          "</span></div>"
      );
    }

    rows.push(
      '<div class="checkout-total-row checkout-total-row--grand"><span>TOTAL</span><span class="checkout-money" data-total="grand" data-value="' +
        state.total +
        '">' +
        formatUsdLuxury(state.total) +
        "</span></div>",
      '<p class="checkout-tax-note">Tax Included</p>'
    );

    return rows.join("");
  }

  function updateOrderTotalsAnimated() {
    calcTotals(state.displayItems);
    animateCheckoutTotals();
  }

  function renderOrderSummary(displayItems) {
    state.displayItems = Array.isArray(displayItems) ? displayItems : [];
    calcTotals(state.displayItems);

    var html = state.displayItems.map(buildLineItemHtml).join("");
    var totalsHtml = renderTotalsHtml();

    var list = document.getElementById("checkout-product-list");
    var totals = document.getElementById("checkout-order-totals");
    var mobileList = document.getElementById("checkout-mobile-product-list");
    var mobileTotals = document.getElementById("checkout-mobile-totals");
    var mobileTotal = document.getElementById("checkout-mobile-total");

    if (list) list.innerHTML = html;
    if (totals) totals.innerHTML = totalsHtml;
    if (mobileList) mobileList.innerHTML = html;
    if (mobileTotals) mobileTotals.innerHTML = totalsHtml;
    if (mobileTotal) {
      mobileTotal.setAttribute("data-value", String(state.total));
      mobileTotal.textContent = formatUsdLuxury(state.total);
    }
    renderDeliveryEstimate();

    var cartCount = document.getElementById("checkout-cart-count");
    if (cartCount) {
      var count = getCartCount() || state.displayItems.reduce(function (s, i) {
        return s + (Number(i.quantity) || 1);
      }, 0);
      if (count > 0) {
        cartCount.textContent = String(count > 99 ? "99+" : count);
        cartCount.hidden = false;
      }
    }
  }

  function showError(message) {
    var errorEl = document.getElementById("checkout-error");
    var loading = document.getElementById("checkout-loading");
    if (loading) loading.classList.add("is-hidden");
    if (errorEl) {
      errorEl.hidden = false;
      errorEl.textContent = message;
    }
    var payBtn = document.getElementById("checkout-pay-btn");
    if (payBtn && state.paymentMode === "custom") {
      payBtn.disabled = false;
      payBtn.hidden = false;
      payBtn.textContent = "Complete Secure Order";
    }
  }

  function clearError() {
    var errorEl = document.getElementById("checkout-error");
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }
  }

  function hideLoading() {
    var loading = document.getElementById("checkout-loading");
    if (loading) loading.classList.add("is-hidden");
    var payBtn = document.getElementById("checkout-pay-btn");
    if (payBtn && state.paymentMode === "custom") {
      payBtn.disabled = false;
      payBtn.hidden = false;
    }
  }

  function getAppearance() {
    if (IS_LUNEVA_CHECKOUT) {
      return {
        theme: "stripe",
        variables: {
          colorPrimary: "#927135",
          colorBackground: "#ffffff",
          colorText: "#1a1714",
          colorDanger: "#a34432",
          fontFamily: "Jost, system-ui, sans-serif",
          borderRadius: "10px",
          spacingUnit: "4px"
        },
        rules: {
          ".Input": {
            backgroundColor: "#ffffff",
            border: "1px solid #e6dfd6"
          },
          ".Tab": {
            backgroundColor: "#f7f3ee",
            border: "1px solid #e6dfd6"
          },
          ".Tab--selected": {
            borderColor: "#927135",
            color: "#1a1714"
          }
        }
      };
    }
    return {
      theme: "night",
      variables: {
        colorPrimary: "#D4AF37",
        colorBackground: "#111111",
        colorText: "#FFFFFF",
        colorDanger: "#D4AF37",
        fontFamily: "Outfit, system-ui, sans-serif",
        borderRadius: "12px",
        spacingUnit: "4px"
      },
      rules: {
        ".Input": {
          backgroundColor: "#111111",
          border: "1px solid rgba(255,255,255,0.12)"
        },
        ".Tab": {
          backgroundColor: "#111111",
          border: "1px solid rgba(255,255,255,0.12)"
        },
        ".Tab--selected": {
          borderColor: "#D4AF37",
          color: "#FFFFFF"
        }
      }
    };
  }

  function createCheckoutSession(pending, modeOptions) {
    var config = getConfig();
    var pricing = getPricing();
    var apiBase = config.apiBaseUrl || window.location.origin;
    var origin = window.location.origin;
    var shippingMethod = IS_LUNEVA_CHECKOUT
      ? "standard"
      : pending.shippingMethod ||
        getSelectedShippingMethod() ||
        (pricing ? pricing.readShippingMethod() : "standard");
    var successUrl =
      pending.successUrl ||
      config.successUrl ||
      (IS_LUNEVA_CHECKOUT
        ? origin + "/luneva/purchase-confirmation/?session_id={CHECKOUT_SESSION_ID}"
        : origin + "/purchase-confirmation.html?session_id={CHECKOUT_SESSION_ID}");
    var returnUrl =
      successUrl.indexOf("{CHECKOUT_SESSION_ID}") !== -1
        ? successUrl
        : successUrl + (successUrl.indexOf("?") === -1 ? "?" : "&") + "session_id={CHECKOUT_SESSION_ID}";
    var modes = modeOptions || {};
    var wantCustom = modes.custom !== false;
    var wantEmbedded = modes.embedded !== false;

    return fetch(apiBase + "/api/create-checkout-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embedded: wantEmbedded,
        custom: wantCustom,
        lineItems: pending.lineItems,
        shippingMethod: shippingMethod,
        discountCode: pending.discountCode || state.discountCode || null,
        customerEmail:
          pending.customerEmail ||
          state.customerEmail ||
          ((document.getElementById("checkout-email") || {}).value || "").trim() ||
          null,
        memberCredential:
          pending.memberCredential ||
          (window.ZYBAR &&
          window.ZYBAR.MemberPricing &&
          window.ZYBAR.MemberPricing.getCredential
            ? window.ZYBAR.MemberPricing.getCredential()
            : null),
        priceId: pending.priceId,
        quantity: pending.quantity,
        productSlug: pending.productSlug,
        size: pending.size,
        powerType: pending.powerType,
        successUrl: successUrl,
        cancelUrl:
          pending.cancelUrl ||
          (IS_LUNEVA_CHECKOUT ? origin + "/luneva/checkout/" : origin + "/checkout/"),
        returnUrl: returnUrl,
        collection: IS_LUNEVA_CHECKOUT ? "luneva" : pending.collection || null,
        visitorId: pending.visitorId || (window.ZYBAR && window.ZYBAR.Analytics ? window.ZYBAR.Analytics.getVisitorId() : null),
        sessionId: pending.sessionId || (window.ZYBAR && window.ZYBAR.Analytics ? window.ZYBAR.Analytics.getSessionId() : null),
        cartId: pending.cartId || (window.ZYBAR && window.ZYBAR.Analytics ? window.ZYBAR.Analytics.getCartId() : null),
        uploadSessionId: pending.uploadSessionId || null,
        fbp: (function () {
          try {
            var m = document.cookie.match(/(?:^|;\s*)_fbp=([^;]+)/);
            return m ? decodeURIComponent(m[1]) : null;
          } catch (e) {
            return null;
          }
        })(),
        fbc: (function () {
          try {
            var m = document.cookie.match(/(?:^|;\s*)_fbc=([^;]+)/);
            if (m) return decodeURIComponent(m[1]);
            var params = new URLSearchParams(window.location.search);
            var fbclid = params.get("fbclid");
            if (fbclid) return "fb.1." + Date.now() + "." + fbclid;
            return null;
          } catch (e) {
            return null;
          }
        })(),
        clientUserAgent: navigator.userAgent || null,
        country:
          pending.country ||
          (window.LunevaCurrency && window.LunevaCurrency.getCountry
            ? window.LunevaCurrency.getCountry()
            : null) ||
          (window.ZYBAR && window.ZYBAR.Analytics && window.ZYBAR.Analytics.getCountry
            ? window.ZYBAR.Analytics.getCountry()
            : null),
        shippingAmountOverride: getLunevaShippingAmountOverrideForSession()
      })
    }).then(function (res) {
      return res.json().then(function (data) {
        return { ok: res.ok, data: data };
      });
    });
  }

  function createCheckoutSessionForMode(modeOptions) {
    if (!state.pending) {
      return Promise.resolve({ ok: false, data: { error: "No checkout in progress." } });
    }
    return createCheckoutSession(state.pending, modeOptions);
  }

  function mountStripeFromSessionResult(result, token) {
    if (!result.ok || !result.data) {
      showError(
        (result.data && result.data.error) ||
          "Could not start checkout. Please go back and try again."
      );
      return Promise.resolve();
    }
    applySessionFlagsFromResult(result);
    if (result.data.url && !result.data.clientSecret) {
      window.location.href = result.data.url;
      return Promise.resolve();
    }
    if (!result.data.clientSecret) {
      showError("Could not start checkout. Please go back and try again.");
      return Promise.resolve();
    }

    var config = getConfig();
    var pk = config.publishableKey || "";
    if (!pk || !window.Stripe) {
      showError("Stripe is not configured.");
      return Promise.resolve();
    }
    var stripe = window.Stripe(pk);
    token = token || ++state.mountToken;

    if (result.data.checkoutMode !== "custom") {
      return mountEmbeddedCheckout(stripe, result.data.clientSecret, token);
    }

    return mountCustomCheckout(result.data.clientSecret, token).catch(function (err) {
      console.warn("Custom checkout unavailable, falling back to embedded:", err);
      if (token !== state.mountToken) return;
      teardownStripeCheckout();
      // Custom session secrets cannot be used with Embedded Checkout — mint a new session.
      return createCheckoutSessionForMode({ custom: false, embedded: true }).then(function (fallback) {
        if (token !== state.mountToken) return;
        if (!fallback.ok || !fallback.data || !fallback.data.clientSecret) {
          showError(
            (fallback.data && fallback.data.error) ||
              (err && err.message) ||
              "Could not start checkout. Please refresh and try again."
          );
          return;
        }
        rememberSession(getSelectedShippingMethod(), fallback);
        return mountEmbeddedCheckout(stripe, fallback.data.clientSecret, token);
      });
    });
  }

  function invalidateSessionCache() {
    state.sessionByShipping = {};
    state.sessionFetchByShipping = {};
  }

  function rememberSession(shippingMethod, result) {
    if (!shippingMethod || !result || !result.ok || !result.data || !result.data.clientSecret) {
      return;
    }
    applyDiscountFromSessionResult(result);
    applySessionFlagsFromResult(result);
    state.sessionByShipping[shippingMethod] = result;
    if (state.displayItems && state.displayItems.length) {
      renderOrderSummary(state.displayItems);
    }
  }

  function getOrCreateSession(shippingMethod) {
    var method = shippingMethod || getSelectedShippingMethod();
    if (state.sessionByShipping[method]) {
      return Promise.resolve(state.sessionByShipping[method]);
    }
    if (state.sessionFetchByShipping[method]) {
      return state.sessionFetchByShipping[method];
    }
    if (!state.pending) {
      return Promise.reject(new Error("Checkout is not ready."));
    }
    var pending = Object.assign({}, state.pending, { shippingMethod: method });
    var request = createCheckoutSession(pending)
      .then(function (result) {
        rememberSession(method, result);
        delete state.sessionFetchByShipping[method];
        return result;
      })
      .catch(function (err) {
        delete state.sessionFetchByShipping[method];
        throw err;
      });
    state.sessionFetchByShipping[method] = request;
    return request;
  }

  function prefetchOtherShippingSessions() {
    if (IS_LUNEVA_CHECKOUT) return;
    var pricing = getPricing();
    if (!pricing || typeof pricing.getShippingMethods !== "function" || !state.pending) return;
    var current = getSelectedShippingMethod();
    pricing.getShippingMethods().forEach(function (row) {
      if (!row || !row.code || row.code === current) return;
      getOrCreateSession(row.code).catch(function () {});
    });
  }

  function teardownStripeCheckout() {
    // Embedded Checkout is a Stripe singleton — must destroy() before creating another.
    try {
      if (state.embeddedCheckout && typeof state.embeddedCheckout.destroy === "function") {
        state.embeddedCheckout.destroy();
      }
    } catch (_) {}
    state.embeddedCheckout = null;

    try {
      if (state.stripeCheckout && typeof state.stripeCheckout.destroy === "function") {
        state.stripeCheckout.destroy();
      }
    } catch (_) {}
    state.stripeCheckout = null;
    state.clientSecret = "";
    state.sessionCustomerEmailSet = false;
    resetPaymentElementReady();

    var paymentMount = document.getElementById("checkout-payment-element");
    if (paymentMount) {
      paymentMount.innerHTML = "";
      paymentMount.hidden = false;
    }
    var expressMount = document.getElementById("checkout-express-element");
    if (expressMount) expressMount.innerHTML = "";
    var expressSection = document.querySelector(".checkout-block--express");
    if (expressSection) expressSection.hidden = false;
    var embeddedHost = document.getElementById("checkout-stripe-embedded");
    if (embeddedHost) {
      embeddedHost.innerHTML = "";
      embeddedHost.hidden = true;
    }
    var payBtn = document.getElementById("checkout-pay-btn");
    if (payBtn) {
      payBtn.hidden = false;
      payBtn.disabled = true;
      payBtn.textContent = "Complete Secure Order";
    }
  }

  function setPaymentRefreshing(isRefreshing) {
    document.documentElement.classList.toggle("checkout-updating-total", !!isRefreshing);
    var payBtn = document.getElementById("checkout-pay-btn");
    if (payBtn && state.paymentMode === "custom") {
      payBtn.disabled = !!isRefreshing || !state.paymentElementReady;
    }
  }

  function syncTotalsFromStripeCheckout(checkout) {
    try {
      var session =
        checkout && typeof checkout.session === "function" ? checkout.session() : null;
      var totalObj =
        (session && session.total && session.total.total) ||
        (checkout && checkout.total && checkout.total.total) ||
        null;
      var stripeMinor = totalObj && totalObj.minorUnitsAmount;
      var stripeLabel = totalObj && totalObj.amount;
      if (!Number.isFinite(Number(stripeMinor))) return;
      var totalUsd = Number(stripeMinor) / 100;
      state.total = totalUsd;
      var grandEl = document.querySelector('[data-total="grand"]');
      if (grandEl) {
        grandEl.textContent = stripeLabel ? String(stripeLabel) : formatUsdLuxury(totalUsd);
        grandEl.setAttribute("data-value", String(totalUsd));
      }
      var mobileTotal = document.getElementById("checkout-mobile-total");
      if (mobileTotal) {
        mobileTotal.textContent = formatUsdLuxury(totalUsd);
        mobileTotal.setAttribute("data-value", String(totalUsd));
      }
    } catch (_) {}
  }

  function expressMethodsAvailable(paymentMethods) {
    if (!paymentMethods) return false;
    if (Array.isArray(paymentMethods)) return paymentMethods.length > 0;
    var keys = Object.keys(paymentMethods);
    for (var i = 0; i < keys.length; i++) {
      var entry = paymentMethods[keys[i]];
      if (entry && entry.available) return true;
    }
    return false;
  }

  /**
   * Swap Stripe to the selected shipping total.
   * Totals update instantly in the UI; payment remounts from a prefetched
   * session when available so the customer rarely waits on the network.
   */
  function refreshCheckoutSession() {
    if (!state.pending) return Promise.resolve();
    var shippingMethod = getSelectedShippingMethod();
    persistShippingSelection(shippingMethod);
    state.pending.shippingMethod = shippingMethod;
    try {
      window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(state.pending));
    } catch (_) {}

    clearError();
    setPaymentRefreshing(true);

    var cached = !!state.sessionByShipping[shippingMethod];

    return getOrCreateSession(shippingMethod)
      .then(function (result) {
        // User may have tapped another method while this request was in flight.
        if (getSelectedShippingMethod() !== shippingMethod) {
          setPaymentRefreshing(false);
          return;
        }
        var token = ++state.mountToken;
        teardownStripeCheckout();
        return mountStripeFromSessionResult(result, token);
      })
      .then(function () {
        if (getSelectedShippingMethod() !== shippingMethod) return;
        setPaymentRefreshing(false);
        clearError();
        if (!cached) prefetchOtherShippingSessions();
      })
      .catch(function (err) {
        console.error(err);
        setPaymentRefreshing(false);
        showError((err && err.message) || "Could not update shipping. Please refresh and try again.");
      });
  }

  function mountCustomCheckout(clientSecret, token) {
    token = token || ++state.mountToken;
    var config = getConfig();
    var publishableKey = config.publishableKey || "";
    if (!publishableKey || !window.Stripe) {
      return Promise.reject(new Error("Stripe is not configured."));
    }

    var stripe = window.Stripe(publishableKey);
    state.clientSecret = clientSecret;

    if (typeof stripe.initCheckout !== "function") {
      return Promise.reject(new Error("Stripe.initCheckout is not available in this browser."));
    }

    // Basil Stripe.js: initCheckout is async and takes fetchClientSecret (not clientSecret).
    // Confirm / update* live on the checkout object (no loadActions).
    var initResult = stripe.initCheckout({
      fetchClientSecret: function () {
        return Promise.resolve(clientSecret);
      },
      elementsOptions: { appearance: getAppearance() }
    });

    return Promise.resolve(initResult)
      .then(function (checkout) {
        if (token !== state.mountToken) return;
        if (!checkout || typeof checkout.createPaymentElement !== "function") {
          throw new Error("Stripe Custom Checkout failed to initialize.");
        }

        state.stripeCheckout = checkout;
        state.paymentMode = "custom";
        resetPaymentElementReady();
        setPayButtonBusy(true, "Complete Secure Order");

        var paymentMount = document.getElementById("checkout-payment-element");
        var paymentElement = null;
        if (paymentMount) {
          paymentMount.hidden = false;
          // Payment Element: cards + PayPal; hide Link; wallets stay in Express.
          paymentElement = checkout.createPaymentElement({
            layout: "tabs",
            wallets: {
              applePay: "never",
              googlePay: "never",
              link: "never"
            },
            paymentMethodOrder: ["card", "paypal"]
          });
          if (paymentElement && typeof paymentElement.on === "function") {
            paymentElement.on("ready", function () {
              if (token !== state.mountToken) return;
              markPaymentElementReady();
            });
          }
          paymentElement.mount("#checkout-payment-element");
          // Safety: if ready never fires but the element iframe did mount, unlock so
          // checkout isn't stuck. If nothing mounted, confirm() would throw the
          // "Payment Element must be mounted" error — ask for a refresh instead.
          setTimeout(function () {
            if (token !== state.mountToken) return;
            if (state.paymentElementReady) return;
            var mountedFrame = document.querySelector("#checkout-payment-element iframe");
            if (mountedFrame) {
              markPaymentElementReady();
            } else {
              showError(
                "The payment form could not load. Please refresh the page and try again."
              );
            }
          }, 8000);
        } else {
          markPaymentElementReady();
        }

        var expressMount = document.getElementById("checkout-express-element");
        var expressSection = document.querySelector(".checkout-block--express");
        var expressElement = null;
        if (expressMount && typeof checkout.createExpressCheckoutElement === "function") {
          try {
            // Apple Pay / Google Pay first; hide Link from express row.
            expressElement = checkout.createExpressCheckoutElement({
              paymentMethods: {
                applePay: "always",
                googlePay: "always",
                link: "never",
                paypal: "auto",
                amazonPay: "never",
                klarna: "never"
              },
              paymentMethodOrder: ["applePay", "googlePay", "paypal"],
              layout: { maxColumns: 2, maxRows: 2, overflow: "auto" }
            });
            expressElement.mount("#checkout-express-element");
            expressElement.on("availablepaymentmethodschange", function (event) {
              var methods = (event && event.paymentMethods) || {};
              if (expressSection) expressSection.hidden = !expressMethodsAvailable(methods);
            });
          } catch (_) {
            if (expressSection) expressSection.hidden = true;
          }
        } else if (expressSection) {
          expressSection.hidden = true;
        }

        hideLoading();
        clearError();
        syncTotalsFromStripeCheckout(checkout);

        // Required for Apple Pay / Google Pay express buttons to complete.
        if (expressElement && typeof expressElement.on === "function") {
          expressElement.on("confirm", function (event) {
            if (window.ZYBAR && window.ZYBAR.Analytics) {
              window.ZYBAR.Analytics.trackPaymentStarted(
                (event && event.expressPaymentType) || "express",
                state.total
              );
            }
            waitForPaymentElementReady()
              .then(function () {
                // Session already has return_url from create — Basil rejects returnUrl here.
                return checkout.confirm({
                  expressCheckoutConfirmEvent: event
                });
              })
              .then(function (confirmResult) {
                if (confirmResult && confirmResult.error) {
                  showError(
                    confirmResult.error.message || "Payment failed. Please try again."
                  );
                  return;
                }
                clearPendingCheckout();
              })
              .catch(function (err) {
                console.error(err);
                showError((err && err.message) || "Payment failed. Please try again.");
              });
          });
        }

        var payBtn = document.getElementById("checkout-pay-btn");
        if (payBtn) payBtn.hidden = false;
      })
      .catch(function (err) {
        teardownStripeCheckout();
        return Promise.reject(err);
      });
  }

  function mountEmbeddedCheckout(stripe, clientSecret, token) {
    token = token || ++state.mountToken;

    // Stripe only allows one Embedded Checkout instance per page.
    try {
      if (state.embeddedCheckout && typeof state.embeddedCheckout.destroy === "function") {
        state.embeddedCheckout.destroy();
      }
    } catch (_) {}
    state.embeddedCheckout = null;

    state.paymentMode = "embedded";
    var expressSection = document.querySelector(".checkout-block--express");
    if (expressSection) expressSection.hidden = true;

    var embeddedHost = document.getElementById("checkout-stripe-embedded");
    var paymentSlot = document.getElementById("checkout-payment-element");
    if (paymentSlot) paymentSlot.hidden = true;
    if (embeddedHost) {
      embeddedHost.innerHTML = "";
      embeddedHost.hidden = false;
    }

    if (typeof stripe.initEmbeddedCheckout !== "function") {
      return Promise.reject(new Error("Stripe Checkout is not available in this browser."));
    }

    return stripe.initEmbeddedCheckout({ clientSecret: clientSecret }).then(function (checkout) {
      if (token !== state.mountToken) {
        try {
          if (checkout && typeof checkout.destroy === "function") checkout.destroy();
        } catch (_) {}
        return;
      }
      state.embeddedCheckout = checkout;
      hideLoading();
      clearError();
      checkout.mount("#checkout-stripe-embedded");
      var payBtn = document.getElementById("checkout-pay-btn");
      if (payBtn) payBtn.hidden = true;
    });
  }

  function mountEmbeddedFallback(stripe, clientSecret) {
    return mountEmbeddedCheckout(stripe, clientSecret);
  }

  function getFormValues() {
    return {
      email: (document.getElementById("checkout-email") || {}).value || "",
      firstName: (document.getElementById("checkout-first-name") || {}).value || "",
      lastName: (document.getElementById("checkout-last-name") || {}).value || "",
      phone: (document.getElementById("checkout-phone") || {}).value || "",
      address: (document.getElementById("checkout-address") || {}).value || "",
      apartment: (document.getElementById("checkout-apartment") || {}).value || "",
      city: (document.getElementById("checkout-city") || {}).value || "",
      state: (document.getElementById("checkout-state") || {}).value || "",
      postcode: (document.getElementById("checkout-postcode") || {}).value || "",
      country:
        (window.ZYBAR &&
          window.ZYBAR.CountrySelector &&
          window.ZYBAR.CountrySelector.getValue()) ||
        (document.getElementById("checkout-country") || {}).value ||
        (IS_LUNEVA_CHECKOUT ? "MY" : "US")
    };
  }

  /**
   * Basil Custom Checkout expects shipping as { name, address: { line1, ... } }.
   * Flat Address fields at the top level are rejected (e.g. "line1 is not an accepted parameter").
   */
  function buildStripeShippingAddress(values) {
    var name = [values.firstName, values.lastName].filter(Boolean).join(" ").trim();
    var address = {
      line1: values.address,
      city: values.city,
      postal_code: values.postcode,
      country: values.country
    };
    if (values.apartment) address.line2 = values.apartment;
    if (values.state) address.state = values.state;
    return {
      name: name,
      address: address
    };
  }

  function validateForm() {
    var form = document.getElementById("checkout-form");
    if (!form) return false;
    if (!form.checkValidity()) {
      form.reportValidity();
      return false;
    }
    return true;
  }

  function loadPayPalSdk(clientId, currency) {
    return new Promise(function (resolve, reject) {
      if (window.paypal && window.paypal.Buttons) {
        resolve(window.paypal);
        return;
      }
      var existing = document.querySelector("script[data-paypal-sdk]");
      if (existing) {
        existing.addEventListener("load", function () {
          resolve(window.paypal);
        });
        existing.addEventListener("error", reject);
        return;
      }
      var script = document.createElement("script");
      script.src =
        "https://www.paypal.com/sdk/js?client-id=" +
        encodeURIComponent(clientId) +
        "&currency=" +
        encodeURIComponent(currency || "USD") +
        "&intent=capture";
      script.setAttribute("data-paypal-sdk", "1");
      script.async = true;
      script.onload = function () {
        resolve(window.paypal);
      };
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function analyticsIds() {
    var a = window.ZYBAR && window.ZYBAR.Analytics ? window.ZYBAR.Analytics : null;
    return {
      visitorId: a && a.getVisitorId ? a.getVisitorId() : null,
      sessionId: a && a.getSessionId ? a.getSessionId() : null,
      cartId: a && a.getCartId ? a.getCartId() : null
    };
  }

  function metaClickIds() {
    var fbp = null;
    var fbc = null;
    try {
      var fbpMatch = document.cookie.match(/(?:^|;\s*)_fbp=([^;]+)/);
      if (fbpMatch) fbp = decodeURIComponent(fbpMatch[1]);
      var fbcMatch = document.cookie.match(/(?:^|;\s*)_fbc=([^;]+)/);
      if (fbcMatch) fbc = decodeURIComponent(fbcMatch[1]);
      if (!fbc) {
        var params = new URLSearchParams(window.location.search);
        var fbclid = params.get("fbclid");
        if (fbclid) fbc = "fb.1." + Date.now() + "." + fbclid;
      }
    } catch (_) {}
    return {
      fbp: fbp,
      fbc: fbc,
      clientUserAgent: navigator.userAgent || null
    };
  }

  function buildPayPalShippingPayload() {
    var values = getFormValues();
    var name = [values.firstName, values.lastName].filter(Boolean).join(" ").trim();
    return {
      name: name,
      line1: values.address,
      line2: values.apartment || undefined,
      city: values.city,
      state: values.state,
      postal_code: values.postcode,
      country: values.country
    };
  }

  function mountPayPalButtons() {
    var section = document.getElementById("checkout-paypal-section");
    var host = document.getElementById("checkout-paypal-buttons");
    if (!section || !host || !state.pending) return Promise.resolve();

    var config = getConfig();
    var apiBase = config.apiBaseUrl || window.location.origin;
    var country =
      (state.pending && state.pending.country) ||
      (window.LunevaCurrency && window.LunevaCurrency.getCountry
        ? window.LunevaCurrency.getCountry()
        : null) ||
      "";
    var qs =
      "?collection=" +
      encodeURIComponent(IS_LUNEVA_CHECKOUT ? "luneva" : "") +
      "&country=" +
      encodeURIComponent(country || "");

    return fetch(apiBase + "/api/paypal/config" + qs, { cache: "no-store" })
      .then(function (res) {
        return res.json();
      })
      .then(function (cfg) {
        if (!cfg || !cfg.enabled || !cfg.clientId) {
          section.hidden = true;
          return null;
        }
        section.hidden = false;
        return loadPayPalSdk(cfg.clientId, cfg.currency || "USD").then(function (paypal) {
          if (!paypal || typeof paypal.Buttons !== "function") {
            section.hidden = true;
            return;
          }
          host.innerHTML = "";
          paypal
            .Buttons({
              style: {
                layout: "vertical",
                color: "gold",
                shape: "rect",
                label: "paypal",
                height: 45
              },
              createOrder: function () {
                if (!validateForm()) {
                  return Promise.reject(new Error("Please complete shipping details first."));
                }
                clearError();
                var pending = state.pending;
                var ids = analyticsIds();
                return fetch(apiBase + "/api/paypal/create-order", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    lineItems: pending.lineItems,
                    shippingMethod: getSelectedShippingMethod(),
                    discountCode: pending.discountCode || state.discountCode || null,
                    customerEmail:
                      ((document.getElementById("checkout-email") || {}).value || "").trim() ||
                      null,
                    collection: IS_LUNEVA_CHECKOUT ? "luneva" : pending.collection || null,
                    country: country || null,
                    shipping: buildPayPalShippingPayload(),
                    visitorId: ids.visitorId,
                    sessionId: ids.sessionId,
                    cartId: ids.cartId,
                    uploadSessionId: pending.uploadSessionId || null
                  })
                }).then(function (res) {
                  return res.json().then(function (data) {
                    if (!res.ok || !data.id) {
                      throw new Error((data && data.error) || "Could not start PayPal.");
                    }
                    state.paypalCheckoutSnapshotId = data.checkoutSnapshotId || null;
                    return data.id;
                  });
                });
              },
              onApprove: function (data) {
                setPayButtonBusy(true, "Processing…");
                clearError();
                var values = getFormValues();
                var ids = analyticsIds();
                var metaIds = metaClickIds();
                return fetch(apiBase + "/api/paypal/capture-order", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    orderId: data.orderID,
                    checkoutSnapshotId: state.paypalCheckoutSnapshotId || null,
                    collection: IS_LUNEVA_CHECKOUT ? "luneva" : null,
                    shippingAmount: state.shipping,
                    shippingMethod: getSelectedShippingMethod(),
                    customer: {
                      email: values.email,
                      firstName: values.firstName,
                      lastName: values.lastName,
                      phone: values.phone,
                      address: values.address,
                      apartment: values.apartment,
                      city: values.city,
                      state: values.state,
                      postcode: values.postcode,
                      country: values.country
                    },
                    visitorId: ids.visitorId,
                    sessionId: ids.sessionId,
                    cartId: ids.cartId,
                    fbp: metaIds.fbp,
                    fbc: metaIds.fbc,
                    clientUserAgent: metaIds.clientUserAgent
                  })
                })
                  .then(function (res) {
                    return res.json().then(function (body) {
                      return { ok: res.ok, body: body };
                    });
                  })
                  .then(function (result) {
                    if (!result.ok || !result.body) {
                      throw new Error(
                        (result.body && result.body.error) || "PayPal payment failed."
                      );
                    }
                    if (IS_LUNEVA_CHECKOUT) {
                      try {
                        window.localStorage.removeItem("luneva.cart.items");
                        window.sessionStorage.removeItem("luneva.checkout.pending");
                      } catch (_) {}
                    } else {
                      try {
                        window.localStorage.removeItem(CART_KEY);
                        window.sessionStorage.removeItem(PENDING_KEY);
                      } catch (_) {}
                    }
                    var url =
                      result.body.confirmUrl ||
                      (IS_LUNEVA_CHECKOUT
                        ? "/luneva/purchase-confirmation/?paypal_order_id=" +
                          encodeURIComponent(data.orderID)
                        : "/purchase-confirmation.html?paypal_order_id=" +
                          encodeURIComponent(data.orderID));
                    window.location.href = url;
                  })
                  .catch(function (err) {
                    console.error(err);
                    setPayButtonBusy(false);
                    showError((err && err.message) || "PayPal payment failed. Please try again.");
                  });
              },
              onError: function (err) {
                console.error(err);
                showError("PayPal error. Please try again or pay by card.");
              },
              onCancel: function () {
                clearError();
              }
            })
            .render(host);
        });
      })
      .catch(function (err) {
        console.warn("PayPal unavailable:", err);
        section.hidden = true;
      });
  }

  function handlePaySubmit(event) {
    event.preventDefault();
    if (state.paymentMode === "embedded") return;
    if (!validateForm()) return;

    if (!state.stripeCheckout) {
      showError("Payment is not ready. Please wait or refresh the page.");
      return;
    }

    setPayButtonBusy(true, "Processing…");

    if (window.ZYBAR && window.ZYBAR.Analytics) {
      window.ZYBAR.Analytics.trackPaymentStarted("card", state.total);
    }

    var values = getFormValues();
    var shippingAddress = buildStripeShippingAddress(values);

    // Only remint when DEVTEST is requested but not yet applied — forced remint
    // on every pay destroy/remounts Payment Element and races confirm() vs ready.
    var needsDevtestRemint =
      isDevtestCode(state.requestedDevtestCode) && !isDevtestCode(state.discountCode);

    syncDevtestFromEmail({ force: needsDevtestRemint })
      .then(function () {
        return waitForPaymentElementReady();
      })
      .then(function () {
        var checkout = state.stripeCheckout;
        if (!checkout) {
          throw new Error("Payment is not ready. Please wait or refresh the page.");
        }
        var emailAlreadySet = sessionHasServerCustomerEmail();
        var updates = [];
        // Only update email when the session was created without customer_email
        // (normal checkout). DEVTEST remints set customer_email server-side —
        // calling updateEmail again throws from Stripe.
        if (
          values.email &&
          !emailAlreadySet &&
          typeof checkout.updateEmail === "function"
        ) {
          updates.push(checkout.updateEmail(values.email));
        }
        if (typeof checkout.updateShippingAddress === "function") {
          updates.push(checkout.updateShippingAddress(shippingAddress));
        }
        if (values.phone && typeof checkout.updatePhoneNumber === "function") {
          updates.push(checkout.updatePhoneNumber(values.phone));
        }
        return Promise.all(updates).then(function () {
          // Do not pass returnUrl — server already set return_url on session create.
          // Email is already on the session (updateEmail above, or server-side
          // customer_email) — passing it again to confirm() is redundant.
          return checkout.confirm({
            phoneNumber: values.phone || undefined,
            shippingAddress: shippingAddress
          });
        });
      })
      .then(function (confirmResult) {
        if (confirmResult && confirmResult.error) {
          throw confirmResult.error;
        }
        clearPendingCheckout();
      })
      .catch(function (err) {
        console.error(err);
        if (window.ZYBAR && window.ZYBAR.Analytics) {
          window.ZYBAR.Analytics.trackPaymentFailed((err && err.message) || "unknown");
        }
        showError((err && err.message) || "Payment could not be completed. Please try again.");
        setPayButtonBusy(false);
      });
  }

  function scheduleShippingRefresh() {
    if (shippingRefreshTimer) clearTimeout(shippingRefreshTimer);
    // Tiny coalesce only — UI totals already updated instantly.
    shippingRefreshTimer = setTimeout(function () {
      shippingRefreshTimer = null;
      refreshCheckoutSession();
    }, 40);
  }

  function handleShippingChange(method) {
    persistShippingSelection(method);
    if (state.pending) {
      state.pending.shippingMethod = method;
      state.pending._shippingChosen = true;
      try {
        window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(state.pending));
      } catch (_) {}
    }
    syncShippingCardStates();
    updateOrderTotalsAnimated();
    renderDeliveryEstimate();
    if (window.ZYBAR && window.ZYBAR.Analytics) {
      window.ZYBAR.Analytics.trackShippingSelected(method, state.total);
    }
    scheduleShippingRefresh();
  }

  function selectShippingMethod(method) {
    var pricing = getPricing();
    var normalized = pricing ? pricing.normalizeShippingMethod(method) : method || "standard";
    var radio = document.querySelector(
      'input[name="shippingMethod"][value="' + normalized + '"]'
    );
    if (!radio) return;
    if (radio.checked) return;
    radio.checked = true;
    handleShippingChange(normalized);
  }

  function wireCountrySelector() {
    var host = document.querySelector("[data-country-select]");
    if (!host) return;

    host.addEventListener("countrychange", function (event) {
      var detail = event && event.detail ? event.detail : {};
      var code = detail.code || "";

      if (window.ZYBAR && window.ZYBAR.Analytics && typeof window.ZYBAR.Analytics.trackEvent === "function") {
        window.ZYBAR.Analytics.trackEvent("checkout_country_selected", { country: code });
      }

      // Country can affect tax/shipping eligibility — rebuild session cache.
      invalidateSessionCache();
      scheduleShippingRefresh();
      if (IS_LUNEVA_CHECKOUT) refreshLunevaDeliveryState();
    });
  }

  function refreshLunevaDeliveryState() {
    if (!IS_LUNEVA_CHECKOUT) return;
    var wasReady = !!state.lunevaAddressReady;
    var ready = lunevaHasDeliveryAddress();
    state.lunevaAddressReady = ready;
    renderShippingOptionsFromCatalog();
    wireShippingMethod();
    updateOrderTotalsAnimated();
    renderDeliveryEstimate();
    var estimateSection = document.getElementById("checkout-estimate-section");
    if (estimateSection) estimateSection.hidden = true;
    if (ready !== wasReady) {
      invalidateSessionCache();
      scheduleShippingRefresh();
    }
  }

  function wireLunevaAddressWatch() {
    if (!IS_LUNEVA_CHECKOUT) return;
    [
      "checkout-address",
      "checkout-city",
      "checkout-postcode",
      "checkout-first-name",
      "checkout-last-name",
      "checkout-state"
    ].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("input", refreshLunevaDeliveryState);
      el.addEventListener("change", refreshLunevaDeliveryState);
    });
    refreshLunevaDeliveryState();
  }

  function wireShippingMethod() {
    updateShippingPriceLabels();
    syncShippingCardStates();

    var cards = Array.prototype.slice.call(
      document.querySelectorAll(".checkout-shipping-option")
    );

    cards.forEach(function (card, index) {
      card.addEventListener("keydown", function (e) {
        if (e.key === "ArrowDown" || e.key === "ArrowRight") {
          e.preventDefault();
          var next = cards[(index + 1) % cards.length];
          var nextRadio = next.querySelector('input[name="shippingMethod"]');
          if (nextRadio) selectShippingMethod(nextRadio.value);
        } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
          e.preventDefault();
          var prev = cards[(index - 1 + cards.length) % cards.length];
          var prevRadio = prev.querySelector('input[name="shippingMethod"]');
          if (prevRadio) selectShippingMethod(prevRadio.value);
        } else if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          var radio = card.querySelector('input[name="shippingMethod"]');
          if (radio) selectShippingMethod(radio.value);
        }
      });
    });

    document.querySelectorAll('input[name="shippingMethod"]').forEach(function (radio) {
      radio.addEventListener("change", function () {
        if (!radio.checked) return;
        handleShippingChange(radio.value);
      });
    });
  }

  function wireBillingToggle() {
    var fields = document.getElementById("checkout-billing-fields");
    document.querySelectorAll('input[name="billingAddress"]').forEach(function (radio) {
      radio.addEventListener("change", function () {
        if (!fields) return;
        fields.hidden = radio.value !== "different" || !radio.checked;
      });
    });
  }

  function wireMobileSummary() {
    var toggle = document.getElementById("checkout-mobile-summary-toggle");
    var panel = document.getElementById("checkout-mobile-summary-panel");
    if (!toggle || !panel) return;

    toggle.addEventListener("click", function () {
      var open = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", open ? "false" : "true");
      panel.hidden = open;
    });
  }

  /**
   * Auto-apply the active tier benefit for a recognized member.
   * Must run before the first Stripe session is created.
   */
  function resolveAutoDiscount() {
    if (isDevtestCode(state.requestedDevtestCode) || isDevtestCode(state.discountCode)) {
      return;
    }
    var pricing = getPricing();
    if (!pricing || typeof pricing.applyDiscountUSD !== "function") return;
    var member = window.ZYBAR && window.ZYBAR.MemberPricing;
    var code = member && member.isActive() ? member.getDiscountCode() : "";
    if (!code) return;

    var subtotal = pricing.calculateCartSubtotal(state.pending && state.pending.displayItems || []);
    var discount = pricing.applyDiscountUSD(code, subtotal);
    if (!(discount > 0)) {
      if (state.pending) delete state.pending.discountCode;
      return;
    }
    state.discount = discount;
    state.discountCode = code;
    if (state.pending) {
      state.pending.discountCode = code;
      state.pending.memberCredential = member.getCredential();
    }
  }

  function syncDevtestFromEmail(options) {
    options = options || {};
    var emailInput = document.getElementById("checkout-email");
    var email = String((emailInput && emailInput.value) || "").trim();
    state.customerEmail = email;
    if (!state.pending) return Promise.resolve();

    if (!isDevtestCode(state.requestedDevtestCode)) return Promise.resolve();

    var emailLooksValid = email.indexOf("@") > 0 && email.indexOf(".") > email.indexOf("@");
    if (!emailLooksValid) return Promise.resolve();

    var prevEmail = String(state.pending.customerEmail || "").trim().toLowerCase();
    var nextEmail = email.toLowerCase();
    var already =
      isDevtestCode(state.pending.discountCode) &&
      prevEmail === nextEmail &&
      isDevtestCode(state.discountCode) &&
      !options.force;

    if (already) return Promise.resolve();

    state.pending.discountCode = DEVTEST_CODE;
    state.pending.customerEmail = email;
    persistRequestedDevtestCode(DEVTEST_CODE);
    try {
      window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(state.pending));
    } catch (_) {}

    invalidateSessionCache();
    return refreshCheckoutSession();
  }

  function wireLunevaEmailDiscount() {
    if (!IS_LUNEVA_CHECKOUT) return;
    var emailInput = document.getElementById("checkout-email");
    if (!emailInput) return;
    var timer = null;

    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        var email = String(emailInput.value || "").trim();
        state.customerEmail = email;
        if (state.pending) state.pending.customerEmail = email;
        var looksValid = email.indexOf("@") > 0 && email.indexOf(".") > email.indexOf("@");
        if (!looksValid) return;
        if (isDevtestCode(state.requestedDevtestCode) || isDevtestCode(state.discountCode)) {
          return;
        }
        invalidateSessionCache();
        refreshCheckoutSession()
          .then(function () {
            renderOrderSummary(state.displayItems || (state.pending && state.pending.displayItems) || []);
          })
          .catch(function (err) {
            console.warn("LUNEVA email discount refresh:", err && err.message);
          });
      }, 450);
    }

    emailInput.addEventListener("change", schedule);
    emailInput.addEventListener("blur", schedule);
  }

  function wireDevtestDiscount() {
    state.requestedDevtestCode = readRequestedDevtestCode();
    if (!isDevtestCode(state.requestedDevtestCode)) return;

    persistRequestedDevtestCode(DEVTEST_CODE);
    // Keep the query param out of casual share screenshots after first load.
    try {
      var url = new URL(window.location.href);
      if (url.searchParams.has("code") || url.searchParams.has("discount")) {
        url.searchParams.delete("code");
        url.searchParams.delete("discount");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    } catch (_) {}

    var emailInput = document.getElementById("checkout-email");
    if (!emailInput) return;

    function schedule() {
      if (emailDiscountTimer) clearTimeout(emailDiscountTimer);
      emailDiscountTimer = setTimeout(function () {
        syncDevtestFromEmail().catch(function (err) {
          console.warn("DEVTEST remint:", err && err.message);
        });
      }, 450);
    }

    emailInput.addEventListener("change", schedule);
    emailInput.addEventListener("blur", schedule);
    emailInput.addEventListener("input", schedule);
  }

  function wireCheckoutDraftSave() {
    var timer = null;
    var lastPayload = "";

    function analyticsIds() {
      var a = window.ZYBAR && window.ZYBAR.Analytics;
      return {
        visitor_id:
          a && typeof a.getVisitorId === "function" ? a.getVisitorId() : null,
        session_id:
          a && typeof a.getSessionId === "function"
            ? a.getSessionId()
            : a && typeof a.getOrCreateSessionId === "function"
              ? a.getOrCreateSessionId()
              : null,
        cart_id: a && typeof a.getCartId === "function" ? a.getCartId() : null
      };
    }

    function saveDraft(force) {
      var values = getFormValues();
      var ids = analyticsIds();
      var payload = {
        email: values.email,
        firstName: values.firstName,
        lastName: values.lastName,
        phone: values.phone,
        address: values.address,
        apartment: values.apartment,
        city: values.city,
        state: values.state,
        postcode: values.postcode,
        country: values.country,
        shippingMethod: getSelectedShippingMethod(),
        brand: IS_LUNEVA_CHECKOUT ? "luneva" : "zybar",
        collection: IS_LUNEVA_CHECKOUT ? "luneva" : null,
        visitor_id: ids.visitor_id,
        session_id: ids.session_id,
        cart_id: ids.cart_id
      };
      var key = JSON.stringify(payload);
      if (!force && key === lastPayload) return;
      lastPayload = key;

      fetch("/api/checkout/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        keepalive: true
      }).catch(function () {});
    }

    function scheduleSave() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        saveDraft(false);
      }, 700);
    }

    [
      "checkout-email",
      "checkout-first-name",
      "checkout-last-name",
      "checkout-phone",
      "checkout-address",
      "checkout-apartment",
      "checkout-city",
      "checkout-state",
      "checkout-postcode",
      "checkout-country"
    ].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("blur", function () {
        saveDraft(true);
      });
      el.addEventListener("change", scheduleSave);
      el.addEventListener("input", scheduleSave);
    });

    window.addEventListener("pagehide", function () {
      saveDraft(true);
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") saveDraft(true);
    });
  }

  function wireLunevaEmailCapture() {
    if (!IS_LUNEVA_CHECKOUT) return;
    var emailInput = document.getElementById("checkout-email");
    if (!emailInput) return;
    var sent = false;
    function maybeTrack() {
      if (sent) return;
      var email = String(emailInput.value || '').trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
      var analytics = window.ZYBAR && window.ZYBAR.Analytics;
      if (!analytics || typeof analytics.track !== 'function') return;
      sent = true;
      analytics.track('email_submitted', {
        collection_id: 'luneva',
        metadata: { collection: 'luneva', email: email, source: 'luneva_checkout' }
      });
    }
    emailInput.addEventListener('blur', maybeTrack);
    emailInput.addEventListener('change', maybeTrack);
  }

  function init() {
    var pending = readPendingCheckout();
    if (!pending) {
      window.location.replace(IS_LUNEVA_CHECKOUT ? "/luneva/shop/" : "/collections/all/");
      return;
    }

    var config = getConfig();
    var origin = window.location.origin;
    var successUrl =
      pending.successUrl ||
      config.successUrl ||
      (IS_LUNEVA_CHECKOUT
        ? origin + "/luneva/purchase-confirmation/?session_id={CHECKOUT_SESSION_ID}"
        : origin + "/purchase-confirmation.html?session_id={CHECKOUT_SESSION_ID}");
    state.returnUrl =
      successUrl.indexOf("{CHECKOUT_SESSION_ID}") !== -1
        ? successUrl
        : successUrl +
          (successUrl.indexOf("?") === -1 ? "?" : "&") +
          "session_id={CHECKOUT_SESSION_ID}";

    state.pending = pending;
    wireDevtestDiscount();
    wireLunevaEmailCapture();
    wireCheckoutDraftSave();
    if (isDevtestCode(state.requestedDevtestCode)) {
      pending.discountCode = DEVTEST_CODE;
    }

    var pricing = getPricing();
    if (pricing) {
      // CRO default: Priority shipping (+$5) unless customer already chose on this checkout.
      if (!pending._shippingChosen) {
        pending.shippingMethod = IS_LUNEVA_CHECKOUT ? "standard" : "priority";
        pricing.writeShippingMethod(pending.shippingMethod);
      }
      if (IS_LUNEVA_CHECKOUT) {
        pending.shippingMethod = "standard";
      }
      renderShippingOptionsFromCatalog();
      var method = IS_LUNEVA_CHECKOUT
        ? "standard"
        : pending.shippingMethod || "priority";
      pricing.writeShippingMethod(method);
      setShippingRadio(method);
      if (Array.isArray(pending.displayItems)) {
        if (IS_LUNEVA_CHECKOUT && window.LunevaCurrency) {
          refreshLunevaPendingPrices(pending);
        } else {
          pending.displayItems = pending.displayItems.map(function (item) {
            var copy = Object.assign({}, item);
            var slug = copy.slug || copy.productSlug || "";
            copy.unitPriceUSD = pricing.calculateProductUnitPrice({
              slug: slug,
              productSlug: slug,
              size: copy.size,
              powerType: copy.powerType
            });
            return copy;
          });
        }
      }
    }

    resolveAutoDiscount();
    renderOrderSummary(pending.displayItems);
    mountPayPalButtons();
    // begin_checkout already tracked when leaving cart — avoid double-counting checkout_started
    wireBillingToggle();
    wireMobileSummary();
    wireCountrySelector();
    wireLunevaAddressWatch();
    wireShippingMethod();
    wireLunevaEmailDiscount();
    window.addEventListener("zybar:member-pricing-change", function () {
      var member = window.ZYBAR && window.ZYBAR.MemberPricing;
      if (!member || !member.isActive() || state.discount > 0) return;
      if (isDevtestCode(state.requestedDevtestCode) || isDevtestCode(state.discountCode)) {
        return;
      }
      resolveAutoDiscount();
      renderOrderSummary(state.displayItems);
      invalidateSessionCache();
      scheduleShippingRefresh();
    });

    var form = document.getElementById("checkout-form");
    if (form) form.addEventListener("submit", handlePaySubmit);

    createCheckoutSession(pending)
      .then(function (result) {
        rememberSession(getSelectedShippingMethod(), result);
        return mountStripeFromSessionResult(result);
      })
      .then(function () {
        prefetchOtherShippingSessions();
        return syncDevtestFromEmail();
      })
      .catch(function (err) {
        console.error(err);
        showError((err && err.message) || "Something went wrong. Please refresh and try again.");
      });
  }

  function start() {
    var pricing = getPricing();
    var member = window.ZYBAR && window.ZYBAR.MemberPricing;
    var pricingReady =
      pricing && typeof pricing.load === "function" ? pricing.load() : Promise.resolve();
    var memberReady = member && member.ready ? member.ready : Promise.resolve();
    var currencyReady =
      IS_LUNEVA_CHECKOUT && !window.LunevaCurrency
        ? new Promise(function (resolve) {
            var script = document.createElement("script");
            script.src = "/js/luneva-currency.js?v=2";
            script.onload = function () {
              if (window.LunevaCurrency && window.LunevaCurrency.ready) {
                window.LunevaCurrency.ready.then(resolve).catch(resolve);
              } else {
                resolve();
              }
            };
            script.onerror = resolve;
            document.head.appendChild(script);
          })
        : IS_LUNEVA_CHECKOUT && window.LunevaCurrency && window.LunevaCurrency.ready
          ? window.LunevaCurrency.ready
          : Promise.resolve();
    Promise.all([pricingReady, memberReady, currencyReady])
      .then(init)
      .catch(function (err) {
        console.error(err);
        init();
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
