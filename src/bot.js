// Бот: на /start отвечает кнопкой «Играть», ставит кнопку мини-аппа в меню. Long polling, без вебхука.

export function startBot(tg, { webAppUrl, channelUrl }) {
  const playButton = (startParam) => ({
    inline_keyboard: [[{ text: '🎮 Играть', web_app: { url: startParam ? `${webAppUrl}?ref=${encodeURIComponent(startParam)}` : webAppUrl } }]],
  });

  const intro = [
    '<b>Укради токены у Дарио</b>',
    '',
    'Мультиплеерное ограбление дата-центра. Тащи токены из хранилища в гараж, пока Дарио не поймал и не выдал «429 Too Many Requests».',
    '',
    `Итоги ограблений и новые игры — в канале ${channelUrl.replace('https://', '')}`,
  ].join('\n');

  tg.call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Играть', web_app: { url: webAppUrl } } })
    .catch((e) => console.error('setChatMenuButton:', e.message));

  let offset = 0;
  let stopped = false;
  (async function poll() {
    while (!stopped) {
      try {
        const updates = await tg.call('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] });
        for (const u of updates) {
          offset = u.update_id + 1;
          const msg = u.message;
          if (!msg?.text?.startsWith('/start')) continue;
          const payload = msg.text.split(' ')[1] || '';
          await tg.call('sendMessage', {
            chat_id: msg.chat.id,
            text: intro,
            parse_mode: 'HTML',
            reply_markup: playButton(payload),
          }).catch((e) => console.error('sendMessage:', e.message));
        }
      } catch (e) {
        console.error('getUpdates:', e.message);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  })();
  return () => { stopped = true; };
}
