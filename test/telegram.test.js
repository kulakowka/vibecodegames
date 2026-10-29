import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { Telegram, displayName } from '../src/telegram.js';
import { makeInitData } from './helpers.js';

const TOKEN = '123456:TEST';
const tg = new Telegram({ token: TOKEN, channel: '@test', dataDir: os.tmpdir() });
const user = { id: 42, first_name: 'Антон', last_name: 'Кулаков', username: 'kulakowka' };

test('принимает настоящий initData', () => {
  const v = tg.validateInitData(makeInitData(TOKEN, user, { startParam: 'ref_7' }));
  assert.equal(v.user.id, 42);
  assert.equal(v.startParam, 'ref_7');
});

test('отклоняет подделку и чужой токен', () => {
  const good = makeInitData(TOKEN, user);
  assert.equal(tg.validateInitData(good.replace('42', '43')), null);
  assert.equal(tg.validateInitData(makeInitData('999:OTHER', user)), null);
  assert.equal(tg.validateInitData(''), null);
  assert.equal(tg.validateInitData('hash=abc'), null);
});

test('отклоняет просроченный initData', () => {
  const old = makeInitData(TOKEN, user, { authDate: Math.floor(Date.now() / 1000) - 2 * 86400 });
  assert.equal(tg.validateInitData(old), null);
});

test('сессия подписывается и не подделывается', () => {
  const token = tg.signSession({ id: 'tg42', name: 'Антон' });
  assert.equal(tg.verifySession(token).id, 'tg42');
  const [body, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ id: 'tg1', name: 'x', exp: 9e9 })).toString('base64url');
  assert.equal(tg.verifySession(`${forged}.${sig}`), null);
  assert.equal(tg.verifySession(`${body}.x${sig.slice(1)}`), null);
  assert.equal(tg.verifySession(tg.signSession({ id: 'a' }, -10)), null);
});

test('имя игрока из Telegram', () => {
  assert.equal(displayName(user), 'Антон Кулаков');
  assert.equal(displayName({ id: 1, username: 'nick' }), 'nick');
  assert.equal(displayName({ id: 1, first_name: 'Очень-очень длинное имя игрока' }).length, 20);
});
