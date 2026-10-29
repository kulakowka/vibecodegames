// Подписанный initData, как его присылает Telegram мини-аппу. Для тестов и локальной проверки.

import crypto from 'node:crypto';

export function makeInitData(token, user, { authDate = Math.floor(Date.now() / 1000), startParam } = {}) {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: 'AAE-test', user: JSON.stringify(user) });
  if (startParam) params.set('start_param', startParam);
  const check = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}
