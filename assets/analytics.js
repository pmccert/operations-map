/**
 * Loads the GA4 tag in a production top-level document so its config sends one
 * pageview with no query, fragment, or referrer. Other documents do not load
 * the Google tag.
 *
 * @pre Runs as a classic script in a browser document that has `document.head`.
 * @invariant The `analyticsEnabled` declaration must stay exactly
 *   `  const analyticsEnabled = false;` (two-space indent, nothing else on the
 *   line); `.github/workflows/deploy-pages.yml` matches that whole line to flip
 *   it to `true`, and production deployment fails if it drifts.
 * @post When disabled or embedded in a frame, no globals or DOM are touched.
 *   Otherwise `window.dataLayer` is created if absent and receives the consent,
 *   set, js, and config commands, and one async no-referrer Google tag script
 *   is appended to `document.head`.
 */
(function trackPageView() {
  const analyticsEnabled = false;
  if (!analyticsEnabled || window.self !== window.top) return;

  const measurementId = 'G-3SRS5FG19C';
  const pageLocation = window.location.origin
    + window.location.pathname.replace(/\/index\.html$/, '/');

  window.dataLayer = window.dataLayer || [];
  function gtag() {
    window.dataLayer.push(arguments);
  }

  const pageContext = {
    page_location: pageLocation,
    page_referrer: '',
    ignore_referrer: true,
  };
  gtag('consent', 'default', {
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  });
  gtag('set', pageContext);
  gtag('js', new Date());
  gtag('config', measurementId, {
    ...pageContext,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  });

  const tag = document.createElement('script');
  tag.async = true;
  tag.referrerPolicy = 'no-referrer';
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
  document.head.append(tag);
})();
