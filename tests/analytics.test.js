import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const siteRoot = new URL('../', import.meta.url);
const loader = readFileSync(new URL('assets/analytics.js', siteRoot), 'utf8');
const productionLoader = enableAnalytics(loader);

/**
 * Mirrors the Pages workflow's `grep -qxF` check and anchored `sed` flip of the
 * deployment marker.
 *
 * @param {string} source Loader source text.
 * @returns {string} Source with the marker line set to `true`.
 * @throws {AssertionError} When the source does not contain exactly one whole
 *   line equal to the marker, which would also fail production deployment.
 */
function enableAnalytics(source) {
  const marker = '  const analyticsEnabled = false;';
  const lines = source.split('\n');
  const markerLines = lines.flatMap((line, index) => (line.replace(/\r$/, '') === marker ? [index] : []));
  assert.equal(markerLines.length, 1, `assets/analytics.js must contain exactly one line equal to ${JSON.stringify(marker)}`);
  const [index] = markerLines;
  lines[index] = lines[index].replace(marker, '  const analyticsEnabled = true;');
  return lines.join('\n');
}

/** Evaluates the loader in a synthetic document and captures commands and script loads. */
function loadAnalytics(source, location, { embedded = false } = {}) {
  const window = { location: new URL(location) };
  window.self = window;
  window.top = embedded ? {} : window;
  const scripts = [];
  const document = {
    referrer: 'https://example.test/private?key=private',
    createElement: () => ({}),
    head: { append: (script) => scripts.push(script) },
  };
  runInNewContext(source, { window, document });
  const commands = Array.from(window.dataLayer ?? [], (command) => Array.from(command));
  return { commands: JSON.parse(JSON.stringify(commands)), scripts };
}

test('local or preview pages and embedded production documents do not load Analytics', () => {
  const location = 'https://example.test/operations-map/preview/pr-1/index.html?fieldteam=1';
  assert.deepEqual(loadAnalytics(loader, location), { commands: [], scripts: [] });
  assert.deepEqual(loadAnalytics(productionLoader, location, { embedded: true }), { commands: [], scripts: [] });
});

test('each site entry point loads the common tag and configures one sanitized pageview', () => {
  for (const page of ['index.html', 'admin/index.html', 'fieldteam/index.html', 'public/index.html', 'public/snowplow/index.html']) {
    const html = readFileSync(new URL(page, siteRoot), 'utf8');
    const sources = [...html.matchAll(/<script async src="([^"]*analytics\.js)"><\/script>/g)];
    assert.equal(sources.length, 1, page);
    assert.equal(new URL(sources[0][1], new URL(page, siteRoot)).href, new URL('assets/analytics.js', siteRoot).href);

    const base = 'https://example.test/operations-map/';
    const { commands, scripts } = loadAnalytics(productionLoader, `${base}${page}?mapFileId=private#secret`);
    assert.deepEqual(
      scripts.map(({ src, async, referrerPolicy }) => ({ src, async, referrerPolicy })),
      [{ src: 'https://www.googletagmanager.com/gtag/js?id=G-3SRS5FG19C', async: true, referrerPolicy: 'no-referrer' }],
    );
    assert.deepEqual(commands[0], ['consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    }]);
    const pageContext = {
      page_location: base + page.replace(/index\.html$/, ''),
      page_referrer: '',
      ignore_referrer: true,
    };
    assert.deepEqual(commands[1], ['set', pageContext]);
    assert.equal(commands[2][0], 'js');
    assert.deepEqual(commands.slice(3), [
      ['config', 'G-3SRS5FG19C', {
        ...pageContext,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
      }],
    ]);
  }
});
