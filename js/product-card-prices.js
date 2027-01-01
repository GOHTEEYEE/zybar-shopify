/**
 * Keeps "From $X" on product cards (home, catalog) identical to the product
 * page: both read ZYBAR.Pricing (Supabase catalog → data/products.json).
 * Cards carry static prices for first paint; this corrects them once pricing loads.
 * A strikethrough is shown only when the catalog defines a real compare-at price.
 */
(function () {
  "use strict";

  function render(pricing) {
    var cards = document.querySelectorAll("[data-card-price]");
    Array.prototype.forEach.call(cards, function (el) {
      var slug = el.getAttribute("data-card-price");
      var amount = Number(
        pricing.calculateProductUnitPrice({ slug: slug, productSlug: slug, size: "30x45", powerType: "usb" })
      );
      if (!(amount > 0)) return;
      el.innerHTML = '<span class="product-card-price-from">From</span> ' + pricing.formatUsd(amount);

      var wrap = el.parentNode;
      var compareEl = wrap && wrap.querySelector(".product-card-price-compare");
      var compare =
        typeof pricing.calculateProductCompareAtPrice === "function"
          ? Number(
              pricing.calculateProductCompareAtPrice({ slug: slug, productSlug: slug, size: "30x45", powerType: "usb" })
            )
          : 0;
      var card = el.closest(".product-card");
      var imageLink = card && card.querySelector(".product-image-link");
      if (imageLink) imageLink.classList.toggle("is-on-sale", compare > amount);
      if (compare > amount) {
        if (!compareEl) {
          compareEl = document.createElement("p");
          compareEl.className = "product-card-price-compare";
          wrap.insertBefore(compareEl, el);
        }
        compareEl.textContent = pricing.formatUsd(compare);
      } else if (compareEl) {
        compareEl.remove();
      }
    });
  }

  function boot() {
    var pricing = window.ZYBAR && window.ZYBAR.Pricing;
    if (!pricing || typeof pricing.load !== "function") return;
    pricing
      .load()
      .then(function () {
        render(window.ZYBAR.Pricing);
      })
      .catch(function () {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
