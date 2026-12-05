import assert from 'node:assert/strict';
import test from 'node:test';
import { parseServerAddress } from './public/connection.js';

test('адрес сервера сохраняется в форме origin', () => {
  assert.equal(parseServerAddress(' localhost:3210 '), 'http://localhost:3210');
  assert.equal(parseServerAddress('http://127.0.0.1:3210/'), 'http://127.0.0.1:3210');
  assert.equal(parseServerAddress('https://Example.org:443/'), 'https://example.org');
});

test('недопустимые протоколы, пути и учётные данные отклоняются', () => {
  for (const address of ['', 'http://', 'ftp://example.org', 'https://u:p@example.org',
    'https://example.org/api', 'https://example.org/?x=1', 'https://example.org/#path']) {
    assert.throws(() => parseServerAddress(address));
  }
});
