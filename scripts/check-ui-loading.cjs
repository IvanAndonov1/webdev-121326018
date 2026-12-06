const assert = require('node:assert/strict');
const { readFileSync, writeFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { chromium } = require('playwright');

const root = resolve(__dirname, '..');
const origin = 'http://127.0.0.1:4173';
const viewport = { width: 380, height: 800 };
const samplesPerPage = 3;
const targetMs = 100;
const pages = [
  {
    name: 'Study Groups', route: '/study-groups', file: 'groups',
    indicator: 'group-status', message: 'Loading courses and study groups…',
    requests: ['/api/courses', '/api/groups'],
  },
  {
    name: 'Study Sessions', route: '/study-sessions', file: 'sessions',
    indicator: 'groups-loading', message: 'Loading your study groups…',
    requests: ['/api/groups'],
  },
];
const fixtures = {
  '/api/courses': [{ id: 1, code: 'CS101', title: 'Computing' }],
  '/api/groups': [],
};

async function measure(browser, spec) {
  const page = await browser.newPage({ viewport });
  let releaseResponses;
  const responsesHeld = new Promise((resolve) => { releaseResponses = resolve; });

  try {
    const html = readFileSync(resolve(root, 'public', spec.file + '.html'), 'utf8');
    const indicatorId = `id="${spec.indicator}"`;
    assert.ok(html.includes(indicatorId), `Missing ${spec.indicator} in ${spec.file}.html`);
    // Annotate the existing text for Chromium's Element Timing API without editing the app.
    const annotatedHtml = html.replace(indicatorId, `${indicatorId} elementtiming="loading-feedback"`);
    const assets = {
      [spec.route]: { body: annotatedHtml, contentType: 'text/html; charset=utf-8' },
      '/styles.css': { path: resolve(root, 'public/styles.css'), contentType: 'text/css' },
      [`/${spec.file}.js`]: {
        path: resolve(root, 'public', spec.file + '.js'),
        contentType: 'text/javascript',
      },
    };

    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (spec.requests.includes(url.pathname)) {
        await responsesHeld;
        return route.fulfill({ json: fixtures[url.pathname] });
      }
      const asset = assets[url.pathname];
      return asset ? route.fulfill(asset) : route.abort();
    });

    await page.addInitScript(() => {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const { width, height } = entry.intersectionRect;
          if (entry.identifier === 'loading-feedback' && entry.renderTime > 0 && width > 0 && height > 0) {
            window.loadingFeedbackPaint ??= entry.renderTime;
          }
        }
      });
      observer.observe({ type: 'element', buffered: true });
    });

    await Promise.all([
      ...spec.requests.map((path) => page.waitForRequest(origin + path, { timeout: 5000 })),
      page.goto(origin + spec.route, { waitUntil: 'domcontentloaded', timeout: 5000 }),
    ]);
    await page.waitForFunction(() => window.loadingFeedbackPaint > 0, null, { timeout: 5000 });
    const indicator = page.getByText(spec.message, { exact: true });
    assert.ok(await indicator.isVisible(), `${spec.name} feedback vanished while its requests were held`);
    const elapsed = await page.evaluate(() => window.loadingFeedbackPaint);

    releaseResponses();
    await indicator.waitFor({ state: 'hidden', timeout: 5000 });
    return elapsed;
  } finally {
    releaseResponses();
    await page.close();
  }
}

function record(result) {
  const path = resolve(root, 'docs/UI.md');
  const source = readFileSync(path, 'utf8');
  const marker = /^(  - Targeted Playwright loading measurement\.).*$/m;
  if (marker.test(source)) {
    writeFileSync(path, source.replace(marker, () => result));
    return;
  }
  const loadingEvidence = /(^- \[[ x]\] \*\*Loading\.\*\*[^\n]*\n[^\n]*)/m;
  assert.ok(loadingEvidence.test(source), 'Could not locate the Loading evidence in docs/UI.md');
  writeFileSync(path, source.replace(loadingEvidence, (section) => section + '\n' + result));
}

async function main() {
  const browser = await chromium.launch();
  try {
    const results = [];
    for (const spec of pages) {
      const times = [];
      for (let sample = 0; sample < samplesPerPage; sample++) times.push(await measure(browser, spec));
      results.push({ name: spec.name, times });
    }
    const meetsTarget = results.every(({ times }) => times.every((ms) => ms <= targetMs));
    const timings = results.map(({ name, times }) =>
      `${name} ${times.map((ms) => `${ms.toFixed(1)} ms`).join(', ')}`,
    ).join('. ');
    const result = `  - Targeted Playwright loading measurement. ${new Date().toISOString().slice(0, 10)}. Chromium ${browser.version()}, viewport ${viewport.width} × ${viewport.height} CSS pixels, fresh page per sample. Chromium Element Timing measured from navigation start to the first in-viewport paint of the initial loading text while the API fixtures were held. The text stayed visible with the responses held and cleared on completion. ${timings}. ${meetsTarget ? 'All samples met the 100 ms comparison target.' : 'At least one sample exceeded the 100 ms comparison target.'} The fixture run measures local frontend rendering with intercepted requests.`;
    console.log(result.trim());
    if (process.argv.includes('--record')) record(result);
    if (!meetsTarget) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
