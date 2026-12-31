import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCounter } from './visits.ts';

const send = vi.fn((_address: string, _options: RequestInit) => Promise.resolve());
const sent = () => send.mock.calls.map(([address]) => new URL(address));

function visit(hostname: string, webdriver = false): void {
  vi.stubGlobal('location', { hostname, hash: '#design=secret', href: `https://${hostname}/#design=secret` });
  vi.stubGlobal('navigator', { webdriver });
  vi.stubGlobal('document', { referrer: 'https://www.youtube.com/' });
  vi.stubGlobal('screen', { width: 390 });
}
beforeEach(() => {
  vi.stubGlobal('fetch', send);
  visit('wingmesh.app');
});
afterEach(() => {
  vi.unstubAllGlobals();
  send.mockReset().mockResolvedValue(undefined);
});

test('a visit says where from and on how wide a screen, and nothing else', () => {
  createCounter('somebody')('/');
  const [hit] = sent();
  expect(hit.origin + hit.pathname).toBe('https://somebody.goatcounter.com/count');
  expect(Object.fromEntries(hit.searchParams)).toEqual({ p: '/', t: 'Opened the app', s: '390', r: 'https://www.youtube.com/' });
  expect(send.mock.calls[0][1].credentials).toBe('omit'); // no cookies
});

test('an action is an event with only its name', () => {
  createCounter('somebody')('fly');
  expect(Object.fromEntries(sent()[0].searchParams)).toEqual({ p: 'fly', t: 'Flew it', e: 'true' });
});

test('every action counts once', () => {
  const count = createCounter('somebody');
  for (const action of ['fly', 'edit', 'fly', 'edit', 'fly'] as const) count(action);
  expect(sent().map((hit) => hit.searchParams.get('p'))).toEqual(['fly', 'edit']);
});

test('nothing is counted without an account, on another address or for a robot', () => {
  createCounter('')('/');
  for (const address of ['localhost', 'somebody.github.io', 'notwingmesh.app']) {
    visit(address);
    createCounter('somebody')('/');
  }
  visit('wingmesh.app', true);
  createCounter('somebody')('/');
  expect(send).not.toHaveBeenCalled();
});

test('a blocked hit does not matter', async () => {
  send.mockRejectedValue(new TypeError('Failed to fetch'));
  expect(() => createCounter('somebody')('fly')).not.toThrow();
  await new Promise((resolve) => setTimeout(resolve)); // an unhandled rejection would fail the run
});
