// this_file: tests/generic-login.test.js
// Sign-in detection of the generic billing reader against a stub document.
import { expect, test } from 'bun:test';

const { readLogin } = await import('../lib/generic-billing.js');

function stub({ inputs = [], headings = [] }) {
  globalThis.location = { origin: 'https://portal.example.test', hostname: 'portal.example.test', pathname: '/billing' };
  globalThis.document = {
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === 'h1,h2' ? headings.map((t) => ({ textContent: t })) : inputs),
  };
}
const input = (button, visible = true) => ({
  offsetWidth: visible ? 100 : 0, offsetHeight: 0, getClientRects: () => (visible ? [1] : []),
  form: { querySelectorAll: () => [{ textContent: button }] },
});

test('an email-first sign-in form counts as signed out; a billing settings form does not', () => {
  try {
    stub({ inputs: [input('CONTINUE WITH EMAIL')] });
    expect(readLogin([]).loggedOut).toBe(true);
    stub({ inputs: [input('Save')] });
    expect(readLogin([]).loggedOut).toBe(false);
    stub({ inputs: [input('Continue', false)] });
    expect(readLogin([]).loggedOut).toBe(false);
    stub({ headings: ['Sign in'] });
    expect(readLogin([]).loggedOut).toBe(true);
  } finally {
    delete globalThis.location;
    delete globalThis.document;
  }
});
