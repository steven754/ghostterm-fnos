import test from 'node:test';
import assert from 'node:assert/strict';
import {
  localHost,
  normalize,
  filterHosts,
  groupHosts,
  bytes,
  join,
  validSnippet,
  browserSafe,
} from '../src/model.ts';

test('normalize IPv6, names and SSH usernames without changing the original', () => {
  const value = { ...localHost, host: ' [2001:DB8::1] ', user: ' Demo ', name: '', tmux: ' logs ' };
  const result = normalize(value);
  assert.equal(result.host, '2001:db8::1');
  assert.equal(result.name, result.host);
  assert.equal(result.user, 'Demo');
  assert.equal(result.tmux, 'logs');
  assert.equal(value.user, ' Demo ');
  assert.equal(normalize({ ...localHost, host: 'Lab.Example.ORG' }).host, 'lab.example.org');
});
test('favorites have one entry and groups, notes and users are searchable', () => {
  const a = { ...localHost, user: 'demo', name: '测试', group: '实验室', note: 'Office' };
  const b = { ...a, user: 'other', name: '测试二', favorite: true };
  const orig = [a, b];
  const r = filterHosts(orig, ' OFFICE ');
  assert.deepEqual(r, [b, a]);
  assert.deepEqual(orig, [a, b]);
  assert.deepEqual(groupHosts(r), [
    ['收藏', [b]],
    ['实验室', [a]],
  ]);
  assert.deepEqual(filterHosts(orig, '实验室'), [b, a]);
  assert.deepEqual(filterHosts(orig, 'demo'), [a]);
  assert.deepEqual(filterHosts(orig, 'none'), []);
});
test('snippets exclude empty and control input', () => {
  for (const s of ['', '   ', 'a\nb', '\r', 'a\tb', '\x1b[A', 'a\u0080', 'abc\u202e'])
    assert.equal(validSnippet(s), false);
  for (const s of ['df -h', 'echo 你好']) assert.ok(validSnippet(s));
});
test('remote paths and binary size units', () => {
  assert.equal(join('/', 'notes.txt'), '/notes.txt');
  assert.equal(join('/path', '文 件.md'), '/path/文 件.md');
  assert.equal(bytes(0), '0 B');
  assert.equal(bytes(1024), '1.0 KiB');
  assert.equal(bytes(1048576 * 128), '128.0 MiB');
});
test('require HTTPS for the NAS, allow local test fixture', () => {
  const orig = Object.getOwnPropertyDescriptor(globalThis, 'location');
  try {
    for (const [url, ok] of [
      ['http://nas.example', false],
      ['http://127.0.0.1:18888', true],
      ['https://nas.example', true],
      ['http://localhost.example', false],
    ]) {
      Object.defineProperty(globalThis, 'location', { value: new URL(url), configurable: true });
      assert.equal(browserSafe(), ok);
    }
  } finally {
    if (orig) Object.defineProperty(globalThis, 'location', orig);
    else delete globalThis.location;
  }
});
