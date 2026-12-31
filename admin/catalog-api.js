/**
 * Prices, discount codes and products through /api/admin/... (auth.js adds the
 * admin session). The public Supabase anon key must not be able to change these.
 */
(function () {
  'use strict';

  var IMAGE_BUCKET = 'product-images';

  function request(method, path, body) {
    var options = { method: method };
    if (body) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    return fetch('/api/admin/' + path, options).then(function (res) {
      return res
        .json()
        .catch(function () {
          return {};
        })
        .then(function (data) {
          if (res.status === 401) {
            throw new Error('Your session has expired. Reload the page and sign in again.');
          }
          if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
          return data;
        });
    });
  }

  /** Resolves with { path, url }. The server names the file and signs a one-time upload. */
  function uploadImage(file, slug) {
    return request('POST', 'product-images', { slug: slug, type: file.type, size: file.size }).then(
      function (upload) {
        return window.supabase.storage
          .from(IMAGE_BUCKET)
          .uploadToSignedUrl(upload.path, upload.token, file, { cacheControl: '3600' })
          .then(function (res) {
            if (res.error) throw res.error;
            return { path: upload.path, url: upload.url };
          });
      }
    );
  }

  /**
   * Runs save(url) with the uploaded image, or save(fallbackUrl) when no file was
   * chosen. If saving fails, the image it just uploaded is deleted again.
   */
  function saveWithImage(file, slug, fallbackUrl, save) {
    if (!file) return save(fallbackUrl);
    return uploadImage(file, slug).then(function (image) {
      return save(image.url).catch(function (err) {
        function rethrow() {
          throw err;
        }
        return request('DELETE', 'product-images/' + encodeURIComponent(image.path)).then(
          rethrow,
          rethrow
        );
      });
    });
  }

  window.AdminCatalog = {
    request: request,
    saveWithImage: saveWithImage
  };
})();
