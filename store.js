import { DatabaseSync } from 'node:sqlite';

// Only groups in the `groups` table are ever stored, or read.
export function openStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      group_id TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL,
      ts INTEGER NOT NULL, from_me INTEGER NOT NULL, PRIMARY KEY (group_id, id));
    CREATE INDEX IF NOT EXISTS messages_by_time ON messages (group_id, ts);
    CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, expires INTEGER NOT NULL);
  `);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const columns = `m.id, m.group_id AS "group", g.name AS group_name, m.sender, m.text, m.ts, m.from_me`;
  const toMessage = ({ ts, from_me, ...m }) => ({ ...m, time: new Date(ts * 1000).toISOString(), from_me: !!from_me });

  return {
    close: () => db.close(),
    getSetting: key => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value,
    setSetting: (key, value) => run('INSERT OR REPLACE INTO settings VALUES (?, ?)', key, value),

    groups: () => db.prepare('SELECT id, name FROM groups ORDER BY name').all(),
    isAllowed: id => !!db.prepare('SELECT 1 FROM groups WHERE id = ?').get(id),
    allow: (id, name) => run('INSERT OR REPLACE INTO groups VALUES (?, ?)', id, name),
    disallow: id => {
      run('DELETE FROM groups WHERE id = ?', id);
      run('DELETE FROM messages WHERE group_id = ?', id);
    },

    save(m) {
      if (!this.isAllowed(m.group)) return;
      run('INSERT OR REPLACE INTO messages VALUES (?, ?, ?, ?, ?, ?)', m.group, m.id, m.sender, m.text, m.ts, m.from_me ? 1 : 0);
    },
    edit: (group, id, text) => run('UPDATE messages SET text = ? WHERE group_id = ? AND id = ?', text, group, id),
    remove: (group, id) => run('DELETE FROM messages WHERE group_id = ? AND id = ?', group, id),

    // Newest `limit` messages before `before` (unix seconds), returned oldest first.
    read: (group, limit, before = Number.MAX_SAFE_INTEGER) => db.prepare(
      `SELECT ${columns} FROM messages m JOIN groups g ON g.id = m.group_id
       WHERE m.group_id = ? AND m.ts < ? ORDER BY m.ts DESC, m.rowid DESC LIMIT ?`
    ).all(group, before, limit).reverse().map(toMessage),
    search: (query, limit, group) => db.prepare(
      `SELECT ${columns} FROM messages m JOIN groups g ON g.id = m.group_id
       WHERE m.text LIKE ? ESCAPE '\\' AND m.group_id = ? ORDER BY m.ts DESC LIMIT ?`
    ).all(`%${query.replace(/[\\%_]/g, '\\$&')}%`, group, limit).map(toMessage),

    addToken: (hash, kind, expires) => {
      run('DELETE FROM tokens WHERE expires < ?', Math.floor(Date.now() / 1000));
      run('INSERT INTO tokens VALUES (?, ?, ?)', hash, kind, expires);
    },
    tokenExpiry: (hash, kind) => db.prepare('SELECT expires FROM tokens WHERE hash = ? AND kind = ?').get(hash, kind)?.expires,
    deleteToken: hash => run('DELETE FROM tokens WHERE hash = ?', hash).changes > 0,
  };
}
