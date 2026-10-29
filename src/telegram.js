// Telegram: проверка initData мини-аппа, подписка на канал, аватарки, подписанные сессии.

import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class Telegram {
  constructor({ token, api = 'https://api.telegram.org', channel, dataDir }) {
    this.token = token;
    this.api = api;
    this.channel = channel;
    this.avatarDir = path.join(dataDir, 'avatars');
    this.sessionKey = crypto.createHash('sha256').update(`session:${token}`).digest();
    this.subCache = new Map(); // userId -> { ok, until }
  }

  async call(method, params = {}) {
    const res = await fetch(`${this.api}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
    });
    const json = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!json.ok) throw new Error(`${method}: ${json.description}`);
    return json.result;
  }

  // https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
  validateInitData(initData, maxAgeSec = 24 * 3600) {
    if (!initData || typeof initData !== 'string') return null;
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return null;
    params.delete('hash');
    const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(this.token).digest();
    const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
    if (expected.length !== hash.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(hash))) return null;
    const authDate = Number(params.get('auth_date'));
    if (!authDate || Date.now() / 1000 - authDate > maxAgeSec) return null;
    let user;
    try { user = JSON.parse(params.get('user')); } catch { return null; }
    if (!user?.id) return null;
    return { user, startParam: params.get('start_param') || '' };
  }

  // true / false, или null, если Telegram не ответил (например, бот не админ в канале)
  async isSubscribed(userId) {
    const cached = this.subCache.get(userId);
    if (cached && cached.until > Date.now()) return cached.ok;
    let ok;
    try {
      const m = await this.call('getChatMember', { chat_id: this.channel, user_id: userId });
      ok = ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member);
    } catch (e) {
      console.error('getChatMember failed:', e.message);
      return null;
    }
    // подписанных помним 10 минут, неподписанных 5 секунд, чтобы «Я подписался» срабатывал сразу
    this.subCache.set(userId, { ok, until: Date.now() + (ok ? 600_000 : 5_000) });
    return ok;
  }

  // Ссылка на файл Telegram содержит токен бота, поэтому аватарку скачиваем сами и раздаём со своего адреса.
  async avatar(userId) {
    const file = path.join(this.avatarDir, `${userId}.jpg`);
    try { return await readFile(file); } catch {}
    const photos = await this.call('getUserProfilePhotos', { user_id: userId, limit: 1 });
    const sizes = photos.photos?.[0];
    if (!sizes?.length) return null;
    const small = sizes.find((s) => s.width >= 160) || sizes[sizes.length - 1];
    const f = await this.call('getFile', { file_id: small.file_id });
    const res = await fetch(`${this.api}/file/bot${this.token}/${f.file_path}`);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    await mkdir(this.avatarDir, { recursive: true });
    await writeFile(file, buf);
    return buf;
  }

  signSession(data, ttlSec = 12 * 3600) {
    const body = Buffer.from(JSON.stringify({ ...data, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
    const sig = crypto.createHmac('sha256', this.sessionKey).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  verifySession(token) {
    const [body, sig] = String(token || '').split('.');
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', this.sessionKey).update(body).digest('base64url');
    if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.exp > Date.now() / 1000 ? data : null;
  }
}

export function displayName(user) {
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return (full || user.username || 'Игрок').slice(0, 20);
}
