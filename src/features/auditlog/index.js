import { Events, AuditLogEvent as A, PermissionFlagsBits } from 'discord.js';
import { db, migrate, getKV, setKV } from '../../core/db.js';
import { canEditAccess } from '../../core/access.js';

/**
 * 監査ログ(ロール・メンバー・チャンネル・メッセージ削除)を、SQLite に、1件ずつ記録して、ダッシュボードで見られるようにする。
 * Discord の監査ログは、45日までしか残らないので、ここでは、90日(AUDITLOG_DAYS)まで残す。
 * 監査ログが作られたときに届くイベントで記録するので、定期的な取りに行きは、しない(軽い)。
 */
migrate(`CREATE TABLE IF NOT EXISTS audit_log (
  guild_id TEXT NOT NULL, id TEXT NOT NULL, cat TEXT NOT NULL, action INTEGER NOT NULL, actor_id TEXT, target_id TEXT, channel_id TEXT, detail TEXT, reason TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, id))`);
migrate('CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log (guild_id, at DESC)');
migrate('CREATE INDEX IF NOT EXISTS idx_audit_log_cat ON audit_log (guild_id, cat, at DESC)');

export const CATS = { role: 'ロール', member: 'メンバー', channel: 'チャンネル', message: 'メッセージ削除' };
export const CAT_OF = new Map([
  [A.RoleCreate, 'role'], [A.RoleUpdate, 'role'], [A.RoleDelete, 'role'], [A.MemberRoleUpdate, 'role'],
  [A.MemberKick, 'member'], [A.MemberPrune, 'member'], [A.MemberBanAdd, 'member'], [A.MemberBanRemove, 'member'], [A.MemberUpdate, 'member'],
  [A.ChannelCreate, 'channel'], [A.ChannelUpdate, 'channel'], [A.ChannelDelete, 'channel'], [A.ChannelOverwriteCreate, 'channel'], [A.ChannelOverwriteUpdate, 'channel'], [A.ChannelOverwriteDelete, 'channel'],
  [A.MessageDelete, 'message'], [A.MessageBulkDelete, 'message'],
]);
export const ACTION_LABEL = {
  [A.RoleCreate]: 'ロールを作成', [A.RoleUpdate]: 'ロールを変更', [A.RoleDelete]: 'ロールを削除', [A.MemberRoleUpdate]: 'ロールを付与・剥奪',
  [A.MemberKick]: 'キック', [A.MemberPrune]: '非アクティブのメンバーを削除', [A.MemberBanAdd]: 'BAN', [A.MemberBanRemove]: 'BAN解除', [A.MemberUpdate]: 'メンバーを変更(ニックネーム・タイムアウトなど)',
  [A.ChannelCreate]: 'チャンネルを作成', [A.ChannelUpdate]: 'チャンネルを変更', [A.ChannelDelete]: 'チャンネルを削除',
  [A.ChannelOverwriteCreate]: 'チャンネルの権限を追加', [A.ChannelOverwriteUpdate]: 'チャンネルの権限を変更', [A.ChannelOverwriteDelete]: 'チャンネルの権限を削除',
  [A.MessageDelete]: 'メッセージを削除', [A.MessageBulkDelete]: 'メッセージをまとめて削除',
};
const DAYS = Math.max(1, Number(process.env.AUDITLOG_DAYS) || 90);
const clip = (v, n = 80) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s == null ? '' : s.length > n ? `${s.slice(0, n)}…` : s; };

/** 変更の中身を、短い文にする(権限の数字などは、そのまま。長いものは、切る) */
export function describe(entry) {
  const out = [], x = entry.extra ?? {};
  if (entry.action === A.MemberRoleUpdate) {
    for (const c of entry.changes ?? []) { const names = (Array.isArray(c.new) ? c.new : []).map((r) => r.name ?? r.id).join('、'); if (names) out.push(`${c.key === '$add' ? '付与' : '剥奪'}: ${clip(names, 120)}`); }
  } else if (entry.action === A.MessageDelete) { out.push(`${x.count ?? 1}件`); }
  else if (entry.action === A.MessageBulkDelete) { out.push(`${entry.extra?.count ?? '?'}件`); }
  else if (entry.action === A.MemberPrune) { out.push(`${x.removed ?? '?'}人(${x.days ?? '?'}日)`); }
  else {
    for (const c of (entry.changes ?? []).slice(0, 5)) out.push(c.old !== undefined && c.new !== undefined ? `${c.key}: ${clip(c.old)} → ${clip(c.new)}` : `${c.key}: ${clip(c.new ?? c.old)}`);
    if ((entry.changes?.length ?? 0) > 5) out.push(`ほか${entry.changes.length - 5}件`);
    if (x.channel?.name || x.role?.name) out.push(clip(x.channel?.name ?? x.role?.name, 40));
  }
  return clip(out.join(' / '), 500);
}

const ins = () => db.prepare('INSERT OR IGNORE INTO audit_log (guild_id, id, cat, action, actor_id, target_id, channel_id, detail, reason, at) VALUES (?,?,?,?,?,?,?,?,?,?)');
/** 1件、記録する。記録したら true */
export function recordEntry(guildId, entry) {
  const cat = CAT_OF.get(entry.action); if (!cat) return false;
  const r = ins().run(guildId, entry.id, cat, entry.action, entry.executorId ?? null, entry.targetId ?? null, entry.extra?.channel?.id ?? null, describe(entry), entry.reason ? clip(entry.reason, 200) : null, entry.createdTimestamp ?? Date.now());
  return Number(r.changes) > 0;
}
export const prune = (now = Date.now()) => db.prepare('DELETE FROM audit_log WHERE at < ?').run(now - DAYS * 86_400_000).changes;

/** 一覧: カテゴリで絞り込み、新しい順。cursor は、前のページの最後の { at, id } */
export function listEntries(guildId, { cat = null, limit = 50, beforeAt = null, beforeId = null } = {}) {
  const lim = Math.min(100, Math.max(1, Number(limit) || 50)), args = [guildId];
  let where = 'guild_id = ?'; if (cat && CATS[cat]) { where += ' AND cat = ?'; args.push(cat); }
  if (beforeAt != null) { where += ' AND (at < ? OR (at = ? AND id < ?))'; args.push(Number(beforeAt), Number(beforeAt), String(beforeId ?? '')); }
  const rows = db.prepare(`SELECT id, cat, action, actor_id, target_id, channel_id, detail, reason, at FROM audit_log WHERE ${where} ORDER BY at DESC, id DESC LIMIT ?`).all(...args, lim + 1);
  return { rows: rows.slice(0, lim), hasMore: rows.length > lim };
}

/** 過去の分を、Discord の監査ログから、取り込む(Discord が持っているのは、45日まで)。裏で動く */
const importing = new Set();
export const importState = (g) => getKV(g, 'auditlog_import', null);
export const isImporting = (g) => importing.has(g);
export async function importPast(guild, { fetchPage = (opts) => guild.fetchAuditLogs(opts) } = {}) {
  const g = guild.id; if (importing.has(g)) return false;
  importing.add(g); const st = { status: 'running', startedAt: Date.now(), scanned: 0, added: 0 }; setKV(g, 'auditlog_import', st);
  (async () => {
    const limitAt = Date.now() - DAYS * 86_400_000; let before = null;
    try {
      for (;;) {
        const page = await fetchPage({ limit: 100, ...(before ? { before } : {}) }), arr = [...page.entries.values()];
        if (!arr.length) break;
        db.exec('BEGIN');
        try { for (const e of arr) { st.scanned++; if ((e.createdTimestamp ?? 0) >= limitAt && recordEntry(g, e)) st.added++; } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
        before = arr.at(-1).id; setKV(g, 'auditlog_import', st);
        if (arr.length < 100 || (arr.at(-1).createdTimestamp ?? 0) < limitAt) break;
      }
      setKV(g, 'auditlog_import', { ...st, status: 'done', finishedAt: Date.now() });
    } catch (e) { console.warn('[auditlog] 取り込みに失敗:', e.message); setKV(g, 'auditlog_import', { ...st, status: 'error', error: e.message }); }
    finally { importing.delete(g); }
  })();
  return true;
}

export default {
  name: 'auditlog',
  title: '監査ログ',
  ui: '/dashboard/features/auditlog.js',
  register({ client, router }) {
    client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => { try { recordEntry(guild.id, entry); } catch (e) { console.warn('[auditlog] 記録に失敗:', e.message); } });
    // まだ取り込んでいないサーバーは、起動のあとに、1度だけ、過去の分を取り込む(順番に、間をあけて)
    client.once(Events.ClientReady, () => {
      let delay = 10_000;
      for (const guild of client.guilds.cache.values()) {
        if (importState(guild.id)?.status === 'done' || !guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog)) continue;
        setTimeout(() => importPast(guild).catch(() => {}), delay).unref?.(); delay += 15_000;
      }
    });
    client.once(Events.ClientReady, () => { try { const n = prune(); if (n) console.log(`[auditlog] 古い記録を ${n}件 消しました`); } catch { /* 次の機会に */ } });
    const t = setInterval(() => { try { prune(); } catch { /* 次の機会に */ } }, 6 * 3600_000); t.unref?.();

    const guard = (req, res) => (canEditAccess(req.access) ? true : (res.status(403).json({ error: '見られるのは、サーバーのオーナー・管理者・運営だけです' }), false));
    router.get('/info', (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild.id, c = db.prepare('SELECT COUNT(*) n, MIN(at) oldest FROM audit_log WHERE guild_id=?').get(g);
      const im = importState(g); res.json({ import: im ? { ...im, status: im.status === 'running' && !isImporting(g) ? 'stopped' : im.status } : null, days: DAYS, count: c.n, oldest: c.oldest, cats: CATS, canView: !!req.guild.members.me?.permissions.has(PermissionFlagsBits.ViewAuditLog) });
    });
    router.post('/import', (req, res) => { // 過去の分を、取り込む(運営・オーナー・管理者)
      if (!guard(req, res)) return;
      res.json({ started: importPast(req.guild) });
    });
    router.get('/list', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, { rows, hasMore } = listEntries(g.id, { cat: req.query.cat, limit: req.query.limit, beforeAt: req.query.before_at ?? null, beforeId: req.query.before_id ?? null });
      const ids = [...new Set(rows.flatMap((r) => [r.actor_id, r.target_id]).filter((u) => u && /^\d+$/.test(u)))].filter((u) => !g.members.cache.has(u));
      for (let k = 0; k < ids.length; k += 100) { try { await g.members.fetch({ user: ids.slice(k, k + 100) }); } catch { /* 取れない人は、IDのまま */ } }
      const nm = (u) => (u ? g.members.cache.get(u)?.displayName ?? g.roles.cache.get(u)?.name ?? g.channels.cache.get(u)?.name ?? null : null);
      res.json({ hasMore, rows: rows.map((r) => ({ ...r, label: ACTION_LABEL[r.action] ?? '操作', catLabel: CATS[r.cat], actor: nm(r.actor_id), target: nm(r.target_id), channel: r.channel_id ? g.channels.cache.get(r.channel_id)?.name ?? null : null })) });
    });
  },
};
