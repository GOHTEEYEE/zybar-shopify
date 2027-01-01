/**
 * Writes the search and share data of every product page (Product JSON-LD and
 * Open Graph tags) from data/products.json. Run it after changing prices, names
 * or descriptions: node scripts/sync-product-seo.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://www.zybar.shop';
const DUAL_POWER_USD = 12;
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/products.json'), 'utf8'));

function attr(html, pattern) {
  const match = pattern.exec(html);
  return match ? match[1] : '';
}

function decode(text) {
  return text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function priceRange(product) {
  const sizes = (catalog.perProductPricesBySize || {})[product.slug] || catalog.pricesBySize;
  const isLuneva = product.collection === 'luneva';
  const fee = Number(product.customDesignFeeUsd) || 0;
  return {
    low: sizes['30x45'] + fee,
    high: sizes['40x60'] + fee + (isLuneva ? 0 : DUAL_POWER_USD)
  };
}

let changed = 0;
catalog.products.forEach(function (product) {
  const file = path.join(ROOT, 'products', product.slug, 'index.html');
  const original = fs.readFileSync(file, 'utf8');
  const isLuneva = product.collection === 'luneva';
  const url = SITE + '/products/' + product.slug + '/';
  const title = attr(original, /<title>([^<]*)<\/title>/);
  const description = attr(original, /<meta name="description"\s+content="([^"]*)"/);
  // LUNEVA pages have no <main>; their gallery holds the first product photo.
  const main = original.slice(original.search(/<main|class="lv-gallery__main"/));
  const src = attr(main, /<img[^>]*\ssrc="(\/[^"]+)"/).split('?')[0];
  if (!title || !description || !src) throw new Error('Missing title, description or image: ' + product.slug);
  const image = SITE + encodeURI(decode(src));
  const price = priceRange(product);

  const data = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: isLuneva ? product.name : product.name.replace(/ LED Car Wall Art$/, '') + (product.productType === 'custom' ? ' LED Car Wall Art' : ' LED Wall Art'),
    sku: product.slug,
    description: decode(description),
    image: image,
    brand: { '@type': 'Brand', name: isLuneva ? 'LUNEVA' : 'ZYBAR' },
    offers: {
      '@type': 'AggregateOffer',
      url: url,
      priceCurrency: 'USD',
      lowPrice: String(price.low),
      highPrice: String(price.high),
      offerCount: isLuneva ? 2 : 4,
      availability: 'https://schema.org/InStock'
    }
  };
  const jsonLd =
    '    <script type="application/ld+json">\n    ' +
    JSON.stringify(data).replace(/</g, '\\u003c') +
    '\n    </script>\n';

  let html = original.replace(/[ \t]*<script type="application\/ld\+json">\s*\{[^<]*"@type":"Product"[^<]*<\/script>\n?/, '');
  const tags = [
    ['property', 'og:type', 'product'],
    ['property', 'og:site_name', isLuneva ? 'LUNEVA' : 'ZYBAR'],
    ['property', 'og:title', title],
    ['property', 'og:description', description],
    ['property', 'og:url', url],
    ['property', 'og:image', image],
    ['name', 'twitter:card', 'summary_large_image']
  ]
    .filter(function (tag) {
      return html.indexOf(tag[0] + '="' + tag[1] + '"') === -1;
    })
    .map(function (tag) {
      return '    <meta ' + tag[0] + '="' + tag[1] + '" content="' + tag[2] + '" />\n';
    })
    .join('');
  html = html.replace(/[ \t]*<\/head>/, function (end) {
    return tags + jsonLd + end;
  });
  if (html !== original) {
    fs.writeFileSync(file, html);
    changed += 1;
  }
});
console.log('Updated ' + changed + ' of ' + catalog.products.length + ' product pages.');
