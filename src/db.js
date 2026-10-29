// SQLite: игроки, раунды, очки. Встроенный node:sqlite, без нативных зависимостей.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export class Db {
  constructor(dataDir) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(path.join(dataDir, 'game.sqlite'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        tg_id INTEGER,
        name TEXT NOT NULL,
        username TEXT,
        ref TEXT,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rounds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ended_at INTEGER NOT NULL,
        humans INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scores (
        round_id INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        score INTEGER NOT NULL,
        PRIMARY KEY (round_id, player_id)
      );
      CREATE INDEX IF NOT EXISTS scores_player ON scores(player_id);
    `);
    this.q = {
      upsert: this.db.prepare(`
        INSERT INTO players (id, tg_id, name, username, ref, first_seen, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, username = excluded.username, last_seen = excluded.last_seen`),
      known: this.db.prepare('SELECT 1 FROM players WHERE tg_id = ?'),
      round: this.db.prepare('INSERT INTO rounds (ended_at, humans) VALUES (?, ?)'),
      score: this.db.prepare('INSERT INTO scores (round_id, player_id, score) VALUES (?, ?, ?)'),
      best: this.db.prepare(`
        SELECT p.id, p.name, MAX(s.score) AS score FROM scores s
        JOIN rounds r ON r.id = s.round_id JOIN players p ON p.id = s.player_id
        WHERE r.ended_at >= ? GROUP BY p.id ORDER BY score DESC, MIN(r.ended_at) LIMIT ?`),
      total: this.db.prepare(`
        SELECT p.id, p.name, SUM(s.score) AS score FROM scores s
        JOIN players p ON p.id = s.player_id GROUP BY p.id ORDER BY score DESC LIMIT ?`),
      myBest: this.db.prepare(`
        SELECT MAX(s.score) AS score FROM scores s JOIN rounds r ON r.id = s.round_id
        WHERE s.player_id = ? AND r.ended_at >= ?`),
      rankAbove: this.db.prepare(`
        SELECT COUNT(*) AS n FROM (SELECT MAX(s.score) AS score FROM scores s JOIN rounds r ON r.id = s.round_id
        WHERE r.ended_at >= ? GROUP BY s.player_id) WHERE score > ?`),
    };
  }

  seen({ id, tgId, name, username, ref }) {
    const now = Date.now();
    this.q.upsert.run(id, tgId ?? null, name, username ?? null, ref || null, now, now);
  }

  // аватарки раздаём только тех, кто сам заходил в игру
  knownTgUser(tgId) {
    return Boolean(this.q.known.get(tgId));
  }

  saveRound(results) {
    const humans = results.filter((r) => !r.bot);
    if (!humans.length) return;
    const { lastInsertRowid } = this.q.round.run(Date.now(), humans.length);
    // нули не храним: игрок мог просто стоять в меню раунд за раундом
    for (const r of humans) if (r.score > 0) this.q.score.run(lastInsertRowid, r.id, r.score);
  }

  leaderboard(meId) {
    const today = startOfDay();
    const mine = meId ? this.q.myBest.get(meId, today)?.score : null;
    return {
      today: this.q.best.all(today, 10),
      allTime: this.q.total.all(10),
      me: mine == null ? null : { best: mine, place: this.q.rankAbove.get(today, mine).n + 1 },
    };
  }
}

// «Сегодня» считаем по времени автора: Тбилиси, UTC+4.
function startOfDay() {
  const offset = 4 * 3600_000;
  return Math.floor((Date.now() + offset) / 86_400_000) * 86_400_000 - offset;
}
