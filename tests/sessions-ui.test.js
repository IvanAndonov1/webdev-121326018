const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../public/sessions.js'), 'utf8');

function createSessionsPage() {
  const elements = new Map();
  const requests = new Map();
  const element = () => ({
    hidden: true,
    children: [],
    addEventListener() {},
    append(...children) { this.children.push(...children); },
    appendChild(child) { this.append(child); },
    replaceChildren() { this.children = []; },
  });
  const loadSessions = runInNewContext(source + '\nloadSessions;', {
    document: {
      querySelector(selector) {
        const node = element();
        elements.set(selector, node);
        return node;
      },
      createElement: element,
    },
    fetch(url) {
      if (url === '/api/groups') return Promise.resolve({ ok: true, json: async () => [] });
      return new Promise((resolve) => requests.set(url, resolve));
    },
  });
  return { elements, requests, loadSessions };
}

function sessionResponse(title) {
  return { ok: true, json: async () => [{ title, starts_at: 0, ends_at: 0 }] };
}

test('R2 an older successful load cannot render after the current group', async () => {
  const { elements, requests, loadSessions } = createSessionsPage();
  const older = loadSessions(1);
  const current = loadSessions(2);

  requests.get('/api/groups/2/sessions')(sessionResponse('Current group'));
  await current;
  requests.get('/api/groups/1/sessions')(sessionResponse('Previous group'));
  await older;

  const titles = elements.get('#sessions-list').children.map((item) => item.children[0].textContent);
  assert.deepEqual(titles, ['Current group']);
});

test('R2 an older error cannot clear the current loading state or show an error', async () => {
  const { elements, requests, loadSessions } = createSessionsPage();
  const older = loadSessions(1);
  const current = loadSessions(2);

  requests.get('/api/groups/1/sessions')({ ok: false, json: async () => ({ error: 'Old request failed' }) });
  await older;
  const state = [
    elements.get('#sessions-loading').hidden,
    elements.get('#sessions-error').hidden,
  ];
  requests.get('/api/groups/2/sessions')(sessionResponse('Current group'));
  await current;

  assert.deepEqual(state, [false, true], 'loading stays visible and error stays hidden');
});
