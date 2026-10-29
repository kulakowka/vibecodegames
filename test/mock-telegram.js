// Заглушка Bot API для локальной проверки входа без настоящего бота.
// node test/mock-telegram.js [порт] [картинка.jpg]
// Подписка: GET /control/subscribe?user=42&on=1  (по умолчанию никто не подписан)
// Сообщение боту: GET /control/message?chat=42&text=/start%20ref_1

import http from 'node:http';
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2]) || 3999;
const photo = process.argv[3] ? readFileSync(process.argv[3]) : null;
const subscribed = new Set();
const log = [];
const updates = [];
let updateId = 1;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (result) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
  if (url.pathname === '/control/subscribe') {
    const id = Number(url.searchParams.get('user'));
    url.searchParams.get('on') === '1' ? subscribed.add(id) : subscribed.delete(id);
    return send({ subscribed: [...subscribed] });
  }
  if (url.pathname === '/control/log') return send(log);
  if (url.pathname === '/control/message') {
    const chat = Number(url.searchParams.get('chat'));
    updates.push({ update_id: updateId++, message: { message_id: updateId, chat: { id: chat, type: 'private' }, from: { id: chat }, text: url.searchParams.get('text') } });
    return send(true);
  }
  if (url.pathname.startsWith('/file/')) {
    if (!photo) return res.writeHead(404).end();
    return res.writeHead(200, { 'content-type': 'image/jpeg' }).end(photo);
  }
  const method = url.pathname.split('/').pop();
  let body = '';
  for await (const c of req) body += c;
  const p = body ? JSON.parse(body) : {};
  log.push({ method, p });
  if (method === 'getChatMember') return send({ status: subscribed.has(p.user_id) ? 'member' : 'left', user: { id: p.user_id } });
  if (method === 'getUserProfilePhotos') return send(photo ? { total_count: 1, photos: [[{ file_id: 'f1', width: 160, height: 160 }]] } : { total_count: 0, photos: [] });
  if (method === 'getFile') return send({ file_id: p.file_id, file_path: 'photos/f1.jpg' });
  if (method === 'getUpdates') {
    const pending = updates.filter((u) => u.update_id >= (p.offset || 0));
    if (pending.length) return send(pending);
    await new Promise((r) => setTimeout(r, 1000));
    return send([]);
  }
  return send(true);
}).listen(port, () => console.log(`mock telegram on :${port}`));
