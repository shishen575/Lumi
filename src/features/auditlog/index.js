import fs from 'node:fs';
import { Events, GatewayIntentBits, AuditLogEvent as A, PermissionFlagsBits, ChannelType } from 'discord.js';
import { db, migrate, getKV, setKV } from '../../core/db.js';
import { canEditAccess } from '../../core/access.js';
import { startSearch, searchJob, cancelSearch, isSearching } from './msgsearch.js';
import { startSpeakers, speakersJob, cancelSpeakers, isCounting } from './speakers.js';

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
  [A.MemberKick]: 'キック', [A.MemberPrune]: '非アクティブのメンバーを削除', [A.MemberBanAdd]: 'BAN', [A.MemberBanRemove]: 'BAN解除', [A.MemberUpdate]: 'メンバーを変更',
  [A.ChannelCreate]: 'チャンネルを作成', [A.ChannelUpdate]: 'チャンネルを変更', [A.ChannelDelete]: 'チャンネルを削除',
  [A.ChannelOverwriteCreate]: 'チャンネルの権限を追加', [A.ChannelOverwriteUpdate]: 'チャンネルの権限を変更', [A.ChannelOverwriteDelete]: 'チャンネルの権限を削除',
  [A.MessageDelete]: 'メッセージを削除', [A.MessageBulkDelete]: 'メッセージをまとめて削除',
};
const DAYS = Math.max(1, Number(process.env.AUDITLOG_DAYS) || 90);
const clip = (v, n = 80) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s == null ? '' : s.length > n ? `${s.slice(0, n)}…` : s; };

/** 変更の中身を記録する(あとで、名前に直して表示できるように、IDや数字は、そのまま残す)。{ t: 短い文, c: [[key, old, new], ...], w: 権限の対象の名前 } */
export function describe(entry) {
  const x = entry.extra ?? {}, t = [], c = [];
  let w = null;
  if (entry.action === A.MemberRoleUpdate) {
    for (const ch of entry.changes ?? []) { const names = (Array.isArray(ch.new) ? ch.new : []).map((r) => r.name ?? r.id).join('、'); if (names) t.push(`${ch.key === '$add' ? '付与' : '剥奪'}: ${clip(names, 120)}`); }
  } else if (entry.action === A.MessageDelete) { t.push(`${x.count ?? 1}件`); }
  else if (entry.action === A.MessageBulkDelete) { t.push(`${x.count ?? '?'}件`); }
  else if (entry.action === A.MemberPrune) { t.push(`${x.removed ?? '?'}人(${x.days ?? '?'}日)`); }
  else {
    for (const ch of (entry.changes ?? []).slice(0, 8)) c.push([ch.key, ch.old === undefined ? null : clip(ch.old, 120), ch.new === undefined ? null : clip(ch.new, 120)]);
    if ((entry.changes?.length ?? 0) > 8) t.push(`ほか${entry.changes.length - 8}件`);
    if ([A.ChannelOverwriteCreate, A.ChannelOverwriteUpdate, A.ChannelOverwriteDelete].includes(entry.action)) w = x.name ?? x.displayName ?? x.user?.username ?? (x.id ?? null);
  }
  return JSON.stringify({ ...(t.length ? { t: t.join(' / ') } : {}), ...(c.length ? { c } : {}), ...(w ? { w: String(w) } : {}) });
}

const PERM_JA = {
  CreateInstantInvite: '招待を作成', KickMembers: 'メンバーをキック', BanMembers: 'メンバーをBAN', Administrator: '管理者', ManageChannels: 'チャンネルの管理', ManageGuild: 'サーバーの管理', AddReactions: 'リアクションの追加',
  ViewAuditLog: '監査ログを表示', PrioritySpeaker: '優先スピーカー', Stream: '配信', ViewChannel: 'チャンネルを見る', SendMessages: 'メッセージを送信', SendTTSMessages: '読み上げメッセージを送信', ManageMessages: 'メッセージの管理',
  EmbedLinks: '埋め込みリンク', AttachFiles: 'ファイルを添付', ReadMessageHistory: 'メッセージ履歴を読む', MentionEveryone: '@everyoneなどにメンション', UseExternalEmojis: '外部の絵文字を使う', ViewGuildInsights: 'サーバーインサイトを見る',
  Connect: '接続', Speak: '発言', MuteMembers: 'メンバーをミュート', DeafenMembers: 'メンバーをスピーカーミュート', MoveMembers: 'メンバーを移動', UseVAD: '音声検出を使う', ChangeNickname: 'ニックネームの変更',
  ManageNicknames: 'ニックネームの管理', ManageRoles: 'ロールの管理', ManageWebhooks: 'ウェブフックの管理', ManageGuildExpressions: '絵文字・スタンプの管理', UseApplicationCommands: 'アプリのコマンドを使う', RequestToSpeak: '発言リクエスト',
  ManageEvents: 'イベントの管理', ManageThreads: 'スレッドの管理', CreatePublicThreads: '公開スレッドを作成', CreatePrivateThreads: '非公開スレッドを作成', UseExternalStickers: '外部のスタンプを使う', SendMessagesInThreads: 'スレッドでメッセージを送信',
  UseEmbeddedActivities: 'アクティビティを使う', ModerateMembers: 'メンバーをタイムアウト', ViewCreatorMonetizationAnalytics: '収益化アナリティクスを見る', UseSoundboard: 'サウンドボードを使う', CreateGuildExpressions: '絵文字・スタンプの作成',
  CreateEvents: 'イベントの作成', UseExternalSounds: '外部のサウンドを使う', SendVoiceMessages: 'ボイスメッセージを送信', SendPolls: '投票を作成', UseExternalApps: '外部のアプリを使う',
  SetVoiceChannelStatus: 'ボイスチャンネルのステータスを設定', PinMessages: 'メッセージのピン留め', BypassSlowmode: '低速モードの影響を受けない',
};
// 同じ権限に、別名がある(ManageEmojisAndStickers と ManageGuildExpressions など)ので、同じ数字は、1つだけ残す(日本語名があるほうを選ぶ)
const FLAG_NAMES = [...Object.entries(PermissionFlagsBits).reduce((m, [name, bit]) => { if (!m.has(bit) || (!(m.get(bit) in PERM_JA) && name in PERM_JA)) m.set(bit, name); return m; }, new Map())].map(([bit, name]) => [name, bit]);
/** 権限の数字(ビット)を、日本語の名前の一覧にする */
export const permNames = (bits) => { try { const v = BigInt(bits); return FLAG_NAMES.filter(([, b]) => (v & b) === b).map(([n]) => PERM_JA[n] ?? n); } catch { return []; } };
const list = (a) => (a.length ? a.join('、') : 'なし');
const CHANNEL_KEYS = new Set(['parent_id', 'channel_id', 'afk_channel_id', 'rules_channel_id', 'public_updates_channel_id', 'system_channel_id']);
const KEY_JA = { name: '名前', topic: 'トピック', parent_id: 'カテゴリ', position: '位置', nsfw: '年齢制限', rate_limit_per_user: '低速モード(秒)', bitrate: 'ビットレート', user_limit: '人数制限', color: '色', hoist: 'メンバー一覧で分けて表示', mentionable: 'メンションを許可', permissions: '権限', allow: '許可', deny: '拒否', nick: 'ニックネーム', communication_disabled_until: 'タイムアウトの終わり', type: '種類' };
/** 1つの変更を、名前に直した文にする。guild があれば、チャンネル・ロールのIDを、名前にする */
export function fmtChange(guild, [k, o, n]) {
  const label = KEY_JA[k] ?? k;
  if (['allow', 'deny', 'permissions'].includes(k)) {
    let add = [], rem = [];
    try { const ob = BigInt(o ?? 0), nb = BigInt(n ?? 0); add = permNames(nb & ~ob); rem = permNames(ob & ~nb); } catch { return `${label}: ${o ?? ''} → ${n ?? ''}`; }
    const parts = [...(add.length ? [`追加: ${list(add)}`] : []), ...(rem.length ? [`外した: ${list(rem)}`] : [])]; // 無い方は、出さない
    return `${label} — ${parts.join(' / ') || '変わりなし'}`;
  }
  const nm = (v) => {
    if (v == null || v === '') return 'なし';
    if (CHANNEL_KEYS.has(k)) return guild?.channels?.cache?.get(String(v))?.name ?? String(v);
    if (k === 'color') { const h = Number(v); return Number.isFinite(h) ? `#${h.toString(16).padStart(6, '0')}` : String(v); }
    if (typeof v === 'string' && /^(true|false)$/.test(v)) return v === 'true' ? 'オン' : 'オフ';
    return String(v);
  };
  return o == null ? `${label}: ${nm(n)}` : n == null ? `${label}: ${nm(o)}(削除)` : `${label}: ${nm(o)} → ${nm(n)}`;
}
/** 保存した内容を、表示用の文にする(古い記録の、ただの文は、そのまま) */
export function renderDetail(guild, detail) {
  if (!detail) return '';
  if (detail[0] !== '{') { // 古い記録(ただの文): 「key: 前 → 後」の形の部分を、いまと同じ表記に直す
    return detail.split(' / ').map((part) => {
      const m = /^([a-z][a-z0-9_]*): (.*)$/s.exec(part); if (!m) return part;
      const [k, v] = [m[1], m[2]], i = v.indexOf(' → ');
      return fmtChange(guild, i >= 0 ? [k, v.slice(0, i), v.slice(i + 3)] : [k, null, v]);
    }).join(' / ');
  }
  try {
    const d = JSON.parse(detail), out = [];
    if (d.w) out.push(`対象: ${guild?.roles?.cache?.get(d.w)?.name ?? guild?.members?.cache?.get(d.w)?.displayName ?? d.w}`);
    for (const ch of d.c ?? []) out.push(fmtChange(guild, ch));
    if (d.t) out.push(d.t);
    return out.join(' / ');
  } catch { return detail; }
}

const COLS = 'guild_id, id, cat, action, actor_id, target_id, channel_id, detail, reason, at';
const ins = (replace = false) => db.prepare(replace // replace: 同じ記録が、すでにあれば、中身を、新しいもので上書きする(取り込み直し)
  ? `INSERT INTO audit_log (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(guild_id, id) DO UPDATE SET cat=excluded.cat, action=excluded.action, actor_id=excluded.actor_id, target_id=excluded.target_id, channel_id=excluded.channel_id, detail=excluded.detail, reason=excluded.reason, at=excluded.at`
  : `INSERT OR IGNORE INTO audit_log (${COLS}) VALUES (?,?,?,?,?,?,?,?,?,?)`);
/** 1件、記録する。記録したら true */
export function recordEntry(guildId, entry, { replace = false } = {}) {
  const cat = CAT_OF.get(entry.action); if (!cat) return false;
  if (!replace && entry.action === A.MemberRoleUpdate && !(entry.changes?.length)) console.log(`[auditlog] ロールの付与・剥奪に、変更の中身がありませんでした (記録 ${entry.id})`); // 原因調べ用
  const r = ins(replace).run(guildId, entry.id, cat, entry.action, entry.executorId ?? null, entry.targetId ?? null, entry.extra?.channel?.id ?? null, describe(entry), entry.reason ? clip(entry.reason, 200) : null, entry.createdTimestamp ?? Date.now());
  return Number(r.changes) > 0;
}
export const prune = (now = Date.now()) => db.prepare('DELETE FROM audit_log WHERE at < ?').run(now - DAYS * 86_400_000).changes;

/** 一覧: カテゴリで絞り込み、新しい順。cursor は、前のページの最後の { at, id } */
export function listEntries(guildId, { cat = null, limit = 50, beforeAt = null, beforeId = null, exclude = [], actions = null, action = null, channel = null, users = null, from = null, to = null } = {}) {
  const lim = Math.min(100, Math.max(1, Number(limit) || 50)), args = [guildId];
  let where = 'guild_id = ?';
  // 画面のフィルター(その場で絞る)
  if (action != null && action !== '') { where += ' AND action = ?'; args.push(Number(action)); }
  if (channel) { where += " AND (channel_id = ? OR (cat = 'channel' AND target_id = ?))"; args.push(String(channel), String(channel)); }
  if (users) { if (!users.length) return { rows: [], hasMore: false }; const q = users.map(() => '?').join(','); where += ` AND (actor_id IN (${q}) OR target_id IN (${q}))`; args.push(...users, ...users); }
  if (from != null && from !== '') { where += ' AND at >= ?'; args.push(Number(from)); }
  if (to != null && to !== '') { where += ' AND at < ?'; args.push(Number(to)); }
  if (actions) { if (!actions.length) return { rows: [], hasMore: false }; where += ` AND action IN (${actions.map(() => '?').join(',')})`; args.push(...actions.map(Number)); } // 見る操作の種類を、選んでいるとき
  if (exclude.length) { const q = exclude.map(() => '?').join(','); where += ` AND (channel_id IS NULL OR channel_id NOT IN (${q})) AND NOT (cat = 'channel' AND target_id IN (${q}))`; args.push(...exclude, ...exclude); } // 除外したチャンネル(メッセージ削除は、そのチャンネル。チャンネルの作成・変更などは、対象のチャンネル) if (cat && CATS[cat]) { where += ' AND cat = ?'; args.push(cat); }
  if (beforeAt != null) { where += ' AND (at < ? OR (at = ? AND id < ?))'; args.push(Number(beforeAt), Number(beforeAt), String(beforeId ?? '')); }
  const rows = db.prepare(`SELECT id, cat, action, actor_id, target_id, channel_id, detail, reason, at FROM audit_log WHERE ${where} ORDER BY at DESC, id DESC LIMIT ?`).all(...args, lim + 1);
  return { rows: rows.slice(0, lim), hasMore: rows.length > lim };
}

/** 過去の分を、Discord の監査ログから、取り込む(Discord が持っているのは、45日まで)。裏で動く */
const importing = new Set();
export const importState = (g) => getKV(g, 'auditlog_import', null);
export const isImporting = (g) => importing.has(g);
export async function importPast(guild, { fetchPage = (opts) => guild.fetchAuditLogs(opts), replace = false } = {}) {
  const g = guild.id; if (importing.has(g)) return false;
  importing.add(g); const st = { status: 'running', startedAt: Date.now(), scanned: 0, added: 0, replace }; setKV(g, 'auditlog_import', st);
  (async () => {
    const limitAt = Date.now() - DAYS * 86_400_000; let before = null;
    try {
      for (;;) {
        const page = await fetchPage({ limit: 100, ...(before ? { before } : {}) }), arr = [...page.entries.values()];
        if (!arr.length) break;
        db.exec('BEGIN');
        try { for (const e of arr) { st.scanned++; if ((e.createdTimestamp ?? 0) >= limitAt && recordEntry(g, e, { replace })) st.added++; } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
        before = arr.at(-1).id; setKV(g, 'auditlog_import', st);
        if (arr.length < 100 || (arr.at(-1).createdTimestamp ?? 0) < limitAt) break;
      }
      setKV(g, 'auditlog_import', { ...st, status: 'done', finishedAt: Date.now() });
    } catch (e) { console.warn('[auditlog] 取り込みに失敗:', e.message); setKV(g, 'auditlog_import', { ...st, status: 'error', error: e.message }); }
    finally { importing.delete(g); }
  })();
  return true;
}

/** 見る操作の種類(設定)。null なら、全部 */
export const getActions = (g) => getKV(g, 'auditlog_actions', null);

/** 除外するチャンネル(設定): カテゴリを選ぶと、その中の、チャンネルとスレッドも、除外する */
export const getExclude = (g) => getKV(g, 'auditlog_exclude', []);
export function excludedIds(guild) {
  const sel = new Set(getExclude(guild.id)); if (!sel.size) return [];
  const out = new Set(sel);
  for (const c of guild.channels.cache.values()) {
    if (sel.has(c.parentId) || (c.isThread?.() && sel.has(c.parent?.parentId))) out.add(c.id);
  }
  return [...out];
}

const EXPORT_MAX = 20000;
/** 人の名前: 「表示名(@ユーザー名)」。名前がなく、ユーザー名だけのときは、だれか分かるように、IDも出す */
export const whoLabel = (m, id) => { const un = m.user?.username; return !un ? m.displayName : m.displayName === un ? `@${un}(ID: ${id})` : `${m.displayName}(@${un})`; };
/** 全員を読み込んだ結果に、いない人は、BOTが止まっている間に抜けた人。覚えている分から、消す(消さないと、名前が残る) */
export function sweepLeft(guild, present) {
  let n = 0; for (const id of [...guild.members.cache.keys()]) if (!present.has(id)) { guild.members.cache.delete(id); n++; }
  if (n) console.log(`[auditlog] ${guild.name ?? guild.id}: サーバーに居ない人を ${n}人、覚えている分から消しました`);
  return n;
}
const lastPresent = new Map(); // 最後に読み込んだ、サーバーに居る人たち
const loading = new Map(); // 全員を読み込み中のサーバー(同時に、何度も読み込まない)
/** サーバーの全員を読み込む。まず、REST(1000人ずつ)で読む。だめなら、ゲートウェイで読む。読んだ人の Map を返す */
export function loadAllMembers(g) {
  if (loading.has(g.id)) return loading.get(g.id);
  const p = (async () => {
    try {
      const all = new Map(); let after = '0';
      for (let i = 0; i < 100; i++) { // 最大10万人
        const page = await g.members.list({ limit: 1000, after, cache: true });
        for (const [id, m] of page) all.set(id, m);
        if (page.size < 1000) break;
        after = [...page.keys()].reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));
      }
      return all;
    } catch (e) {
      console.warn(`[auditlog] ${g.name ?? g.id}: REST で全員を読めませんでした(${e?.message ?? e})。ゲートウェイで読み直します`);
      return await g.members.fetch({ time: 60_000 });
    }
  })().finally(() => loading.delete(g.id));
  loading.set(g.id, p); return p;
}
const gone = new Set(); // サーバーに居ないと分かった人(サーバー:人)
const fullAt = new Map(); // サーバーの、メンバー全員を読み込んだ時刻(10分に1回まで)
const freshAt = new Map(); // 名前を取り直した時刻(サーバー:人)
const fmtJst = (t) => new Date(Number(t) + 9 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
/** CSVの1つのセル。「=」「+」「-」「@」で始まる文字は、表計算ソフトで、式として動かないように、先頭に ' を付ける */
export const csvCell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

/** 人を探す: IDか、名前の一部。複数に当てはまるときは、候補を返す */
export async function resolveUser(g, q) {
  if (/^\d{15,25}$/.test(q)) { const m = g.members.cache.get(q) ?? await g.members.fetch(q).catch(() => null); return { id: q, label: m ? `${m.displayName}(@${m.user.username})` : q, inGuild: !!m }; }
  const ql = q.toLowerCase(), hit = [...g.members.cache.values()].filter((m) => [m.displayName, m.user?.username, m.user?.globalName].some((n) => String(n ?? '').normalize('NFKC').toLowerCase().includes(ql)));
  if (!hit.length) return { error: '当てはまる人が、見つかりません(抜けた人は、IDで探してください)', code: 404 };
  if (hit.length > 1) return { choices: hit.slice(0, 25).map((m) => ({ id: m.id, label: `${m.displayName}(@${m.user.username})` })), more: hit.length > 25 };
  return { id: hit[0].id, label: `${hit[0].displayName}(@${hit[0].user.username})`, inGuild: true };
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
    // 除外するチャンネル: 選べるチャンネル(カテゴリごと)と、いま選んでいるもの
    router.get('/exclude', (req, res) => {
      if (!guard(req, res)) return;
      const ch = [...req.guild.channels.cache.values()].filter((c) => !c.isThread?.());
      const cats = ch.filter((c) => c.type === ChannelType.GuildCategory).sort((a, b) => a.position - b.position);
      const rest = (pid) => ch.filter((c) => c.type !== ChannelType.GuildCategory && (c.parentId ?? null) === pid).sort((a, b) => a.position - b.position).map((c) => ({ id: c.id, name: c.name }));
      res.json({ selected: getExclude(req.guild.id), groups: [...cats.map((c) => ({ id: c.id, name: c.name, channels: rest(c.id) })), { id: null, name: 'カテゴリなし', channels: rest(null) }].filter((g) => g.id || g.channels.length) });
    });
    router.get('/speakers/channels', (req, res) => {
      if (!guard(req, res)) return;
      const ch = [...req.guild.channels.cache.values()].filter((c) => !c.isThread?.() && c.isTextBased?.() !== false);
      const all = [...req.guild.channels.cache.values()].filter((c) => !c.isThread?.());
      const cats = all.filter((c) => c.type === ChannelType.GuildCategory).sort((a, b) => a.position - b.position);
      const rest = (pid) => ch.filter((c) => c.type !== ChannelType.GuildCategory && (c.parentId ?? null) === pid).sort((a, b) => a.position - b.position).map((c) => ({ id: c.id, name: c.name }));
      res.json({ groups: [...cats.map((c) => ({ id: c.id, name: c.name, channels: rest(c.id) })), { id: null, name: 'カテゴリなし', channels: rest(null) }].filter((g) => g.id || g.channels.length) });
    });
    router.put('/exclude', (req, res) => {
      if (!guard(req, res)) return;
      const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(String))].filter((id) => req.guild.channels.cache.has(id)).slice(0, 500);
      setKV(req.guild.id, 'auditlog_exclude', ids); res.json({ selected: ids });
    });
    // 見る操作の種類(ロールの作成・BANなど、ひとつずつ選べる)
    router.get('/actions', (req, res) => {
      if (!guard(req, res)) return;
      const sel = getActions(req.guild.id), all = [...CAT_OF.keys()];
      res.json({ selected: sel ?? all, groups: Object.entries(CATS).map(([cat, name]) => ({ cat, name, actions: all.filter((a) => CAT_OF.get(a) === cat).map((a) => ({ code: a, label: ACTION_LABEL[a] })) })) });
    });
    router.put('/actions', (req, res) => {
      if (!guard(req, res)) return;
      const all = [...CAT_OF.keys()], codes = [...new Set((Array.isArray(req.body?.codes) ? req.body.codes : []).map(Number))].filter((c) => CAT_OF.has(c));
      setKV(req.guild.id, 'auditlog_actions', codes.length === all.length ? null : codes); res.json({ selected: codes });
    });
    // 各ロールの、いまの権限(日本語の名前で)。ロールの権限の見直しに使う
    router.get('/roles', (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, DANGER = ['管理者', 'サーバーの管理', 'ロールの管理', 'チャンネルの管理', 'メンバーをキック', 'メンバーをBAN', '@everyoneなどにメンション', 'ウェブフックの管理', 'メッセージの管理', 'メンバーをタイムアウト'];
      const roles = [...g.roles.cache.values()].sort((a, b) => b.position - a.position).map((r) => {
        const perms = permNames(r.permissions.bitfield);
        return { id: r.id, name: r.id === g.id ? '@everyone(全員)' : r.name, color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : null, members: r.id === g.id ? g.memberCount : r.members.size, managed: !!r.managed, admin: r.permissions.has(PermissionFlagsBits.Administrator), perms };
      });
      res.json({ danger: DANGER, all: Object.values(PERM_JA), roles });
    });
    // ---- 特定のユーザーの発言を、期間を決めて、見る(Discordの履歴から、その場で集める。保存はしない) ----
    const jobView = (j, limit = 500) => (j ? { status: j.status, userId: j.userId, userLabel: j.userLabel, from: j.from, to: j.to, total: j.total, done: j.done, scanned: j.scanned, found: j.found, truncated: j.truncated, error: j.error, startedAt: j.startedAt, finishedAt: j.finishedAt, results: j.results.slice(0, limit), shown: Math.min(j.results.length, limit), kept: j.results.length } : null);
    router.get('/msg/status', (req, res) => { if (!guard(req, res)) return; res.json({ intent: client.options.intents.has(GatewayIntentBits.MessageContent), job: jobView(searchJob(req.guild.id)) }); });
    router.post('/msg/search', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, b = req.body ?? {};
      if (!client.options.intents.has(GatewayIntentBits.MessageContent)) return res.status(400).json({ error: '発言の本文を読めません。環境変数 MESSAGE_CONTENT_INTENT=1 を設定して(Developer Portal の「MESSAGE CONTENT INTENT」を先にオンにして)、BOTを再起動してください' });
      if (isSearching(g.id)) return res.status(409).json({ error: 'いま、ほかの検索を、しています。終わるまで、待つか、止めてください' });
      const q = String(b.user ?? '').trim().normalize('NFKC'), from = Number(b.from), to = Number(b.to), now = Date.now();
      if (!q) return res.status(400).json({ error: 'ユーザー(名前の一部かID)を入れてください' });
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return res.status(400).json({ error: '期間が、正しくありません' });
      if (to - from > 92 * 86_400_000) return res.status(400).json({ error: '期間は、最大 92日までです' });
      const who = await resolveUser(g, q); if (who.error) return res.status(who.code ?? 400).json({ error: who.error }); if (who.choices) return res.json(who);
      const userId = who.id, label = who.label;
      console.log(`[auditlog] ${req.actor?.id ?? '?'} が、発言を検索しました (対象 ${userId} / ${new Date(from).toISOString().slice(0, 10)}〜${new Date(Math.min(to, now)).toISOString().slice(0, 10)})`);
      const job = startSearch(g, { userId, userLabel: label, from, to: Math.min(to, now), by: req.actor?.id ?? null });
      res.json({ started: !!job, job: jobView(job) });
    });
    router.post('/msg/cancel', (req, res) => { if (!guard(req, res)) return; res.json({ stopped: cancelSearch(req.guild.id) }); });
    router.get('/msg/export.csv', (req, res) => {
      if (!guard(req, res)) return;
      const j = searchJob(req.guild.id); if (!j) return res.status(404).json({ error: '結果が、ありません(結果は、終わってから15分で消えます)' });
      const rows = j.results.map((r) => [fmtJst(r.at), r.channel, r.content, r.files.join(' / '), r.reply ? '返信' : '', r.url]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="messages-${j.userId}.csv"`);
      res.send('\uFEFF' + [['日時(日本時間)', 'チャンネル', '内容', '添付ファイル', '返信', 'リンク'], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    // ---- 選んだチャンネルで、喋った人の一覧(Discordの履歴から、その場で集める。保存はしない) ----
    const spView = (j) => (j ? { status: j.status, from: j.from, to: j.to, total: j.total, done: j.done, scanned: j.scanned, truncated: j.truncated, error: j.error, startedAt: j.startedAt, finishedAt: j.finishedAt, channels: j.channelIds.map((id) => req0(j, id)), users: [...j.users.values()].sort((a, b) => b.count - a.count).slice(0, 2000).map((u) => ({ id: u.id, name: u.name, bot: u.bot, count: u.count, first: u.first, last: u.last, channels: [...u.channels].slice(0, 20), msgs: u.msgs.slice(0, 50) })), intent: client.options.intents.has(GatewayIntentBits.MessageContent), timeline: j.timeline.slice(0, 1000), timelineTotal: j.timeline.length, allRows: j.rows, msgsCut: j.msgsCut, userCount: j.users.size } : null);
    const req0 = (j, id) => j.names?.get(id) ?? id;
    router.get('/speakers/status', (req, res) => { if (!guard(req, res)) return; res.json({ job: spView(speakersJob(req.guild.id)) }); });
    router.post('/speakers/start', (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, b = req.body ?? {}, from = Number(b.from), to = Number(b.to), now = Date.now();
      const ids = [...new Set((Array.isArray(b.channels) ? b.channels : []).map(String))].filter((id) => g.channels.cache.has(id)).slice(0, 200);
      if (!ids.length) return res.status(400).json({ error: 'チャンネルを、1つ以上、選んでください' });
      if (isCounting(g.id)) return res.status(409).json({ error: 'いま、ほかの集計を、しています。終わるまで、待つか、止めてください' });
      if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return res.status(400).json({ error: '期間が、正しくありません' });
      if (to - from > 92 * 86_400_000) return res.status(400).json({ error: '期間は、最大 92日までです' });
      console.log(`[auditlog] ${req.actor?.id ?? '?'} が、チャンネルの発言者を集計しました (${ids.length}件 / ${new Date(from).toISOString().slice(0, 10)}〜${new Date(Math.min(to, now)).toISOString().slice(0, 10)})`);
      const job = startSpeakers(g, { channelIds: ids, from, to: Math.min(to, now), by: req.actor?.id ?? null });
      if (job) job.names = new Map(ids.map((id) => [id, g.channels.cache.get(id)?.name ?? id]));
      res.json({ started: !!job, job: spView(job) });
    });
    router.post('/speakers/cancel', (req, res) => { if (!guard(req, res)) return; res.json({ stopped: cancelSpeakers(req.guild.id) }); });
    router.get('/speakers/all.csv', (req, res) => {
      if (!guard(req, res)) return;
      const j = speakersJob(req.guild.id); if (!j?.file || !fs.existsSync(j.file)) return res.status(404).json({ error: '結果が、ありません(結果は、終わってから15分で消えます)' });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="channel-messages.csv"');
      fs.createReadStream(j.file).on('error', () => res.end()).pipe(res);
    });
    router.get('/speakers/messages.csv', (req, res) => {
      if (!guard(req, res)) return;
      const j = speakersJob(req.guild.id); if (!j) return res.status(404).json({ error: '結果が、ありません(結果は、終わってから15分で消えます)' });
      const rows = j.timeline.map((m) => [m.at, fmtJst(m.at), m.userName, m.userId, m.channel, m.content, m.files.join(' / '), m.url]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="speakers-messages.csv"');
      res.send('\uFEFF' + [['日時(日本時間)', '名前', 'ID', 'チャンネル', '内容', '添付ファイル', 'リンク'], ...rows.map((r) => r.slice(1))].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    router.get('/speakers/export.csv', (req, res) => {
      if (!guard(req, res)) return;
      const j = speakersJob(req.guild.id); if (!j) return res.status(404).json({ error: '結果が、ありません(結果は、終わってから15分で消えます)' });
      // 出す列を、選べる(cols=name,id,...)。選ばないときは、全部
      const COLS = [['name', '名前', (u) => u.name], ['id', 'ID', (u) => u.id], ['bot', 'BOT', (u) => (u.bot ? 'BOT' : '')], ['count', '発言の数', (u) => u.count], ['first', '最初の発言(日本時間)', (u) => fmtJst(u.first)], ['last', '最後の発言(日本時間)', (u) => fmtJst(u.last)], ['channels', '発言したチャンネル', (u) => [...u.channels].join(' / ')]];
      const want = String(req.query.cols ?? '').split(',').filter(Boolean), cols = COLS.filter(([k]) => !want.length || want.includes(k));
      if (!cols.length) return res.status(400).json({ error: '出す列を、1つ以上、選んでください' });
      const rows = [...j.users.values()].sort((a, b) => b.count - a.count).map((u) => cols.map(([, , f]) => f(u)));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="speakers.csv"');
      res.send('\uFEFF' + [cols.map(([, h]) => h), ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    // ---- ロールを持っている人の一覧 ----
    const membersOf = async (g, roleId) => {
      const role = g.roles.cache.get(roleId); if (!role) return null;
      let present = null, stale = false; // present: いま、サーバーに居る人(全員を読み込めたとき)
      if (Date.now() - (fullAt.get(g.id) ?? 0) > 30_000) {
        try { present = await loadAllMembers(g); fullAt.set(g.id, Date.now()); sweepLeft(g, present); lastPresent.set(g.id, { ids: new Set(present.keys()), at: Date.now() }); } catch (e) { stale = true; console.warn(`[auditlog] ${g.name ?? g.id}: 全員を読み込めませんでした(${e?.message ?? e})`); } // 全員を読み込む(抜けた人を、確実に外すため)
      }
      const checked = lastPresent.get(g.id) ?? null; // 居る人の、確認済みの一覧(読み込めなかったときも、前回の分で照らす)
      let got = new Map();
      try { got = new Map(db.prepare("SELECT user_id, MIN(at) at FROM role_log WHERE guild_id=? AND role_id=? AND action='add' GROUP BY user_id").all(g.id, roleId).map((x) => [x.user_id, x.at])); } catch { /* 記録が無ければ、空 */ }
      // @everyone(全員)のときは、ロールが1つもない人(@everyone だけの人)を、除く
      const base = roleId === g.id ? [...g.members.cache.values()].filter((m) => m.roles.cache.size > 1) : [...role.members.values()];
      const list = base
        .filter((m) => !checked || checked.ids.has(m.id)).map((m) => ({ id: m.id, name: whoLabel(m, m.id), bot: !!m.user?.bot, joinedAt: m.joinedTimestamp ?? null, obtainedAt: got.get(m.id) ?? null, roles: [...m.roles.cache.values()].filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position).map((r) => r.name) }));
      list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
      return { role: { id: role.id, name: roleId === g.id ? '@everyone(ロールのある人だけ)' : role.name }, members: list, stale, checkedCount: checked?.ids.size ?? null, checkedAt: checked?.at ?? null };
    };
    // ---- ロールで、見られるチャンネルの一覧(そのロールだけを持つ人が、見られるチャンネル) ----
    const CH_KIND = new Map([[ChannelType.GuildText, '💬 テキスト'], [ChannelType.GuildAnnouncement, '📢 アナウンス'], [ChannelType.GuildVoice, '🔊 ボイス'], [ChannelType.GuildStageVoice, '🎙️ ステージ'], [ChannelType.GuildForum, '🗂️ フォーラム'], [ChannelType.GuildMedia, '🖼️ メディア']]);
    // subject: ロール(Role)か、人(GuildMember)。permissionsFor は、どちらでも使える
    const channelsFor = (g, subject, admin, name) => {
      const all = [...g.channels.cache.values()].filter((c) => !c.isThread?.());
      const cats = all.filter((c) => c.type === ChannelType.GuildCategory).sort((a, b) => a.position - b.position);
      const row = (c) => {
        const p = c.permissionsFor(subject); if (!p?.has(PermissionFlagsBits.ViewChannel)) return null;
        const voice = c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice;
        const act = voice ? p.has(PermissionFlagsBits.Connect) : c.type === ChannelType.GuildForum || c.type === ChannelType.GuildMedia ? p.has(PermissionFlagsBits.SendMessagesInThreads) : p.has(PermissionFlagsBits.SendMessages);
        return { id: c.id, name: c.name, kind: CH_KIND.get(c.type) ?? 'その他', act, actLabel: voice ? '参加できる' : c.type === ChannelType.GuildForum || c.type === ChannelType.GuildMedia ? '投稿できる' : '書ける' };
      };
      const rest = (pid) => all.filter((c) => c.type !== ChannelType.GuildCategory && (c.parentId ?? null) === pid).sort((a, b) => a.position - b.position).map(row).filter(Boolean);
      const groups = [...cats.map((c) => ({ id: c.id, name: c.name, channels: rest(c.id) })), { id: null, name: 'カテゴリなし', channels: rest(null) }].filter((x) => x.channels.length);
      const total = all.filter((c) => c.type !== ChannelType.GuildCategory).length;
      return { role: { id: subject.id, name }, admin, total, visible: groups.reduce((n, x) => n + x.channels.length, 0), groups };
    };
    const channelsOf = (g, roleId) => { const role = g.roles.cache.get(roleId); return role ? channelsFor(g, role, role.permissions.has(PermissionFlagsBits.Administrator), roleId === g.id ? '@everyone(全員)' : role.name) : null; };
    router.get('/roles/:id/channels', (req, res) => {
      if (!guard(req, res)) return;
      const r = channelsOf(req.guild, String(req.params.id)); if (!r) return res.status(404).json({ error: 'そのロールは、ありません' });
      res.json(r);
    });
    // チャンネルを、見られるロールと、人(押したチャンネルの、見られる人たち)
    router.get('/channels/:cid/viewers', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, c = g.channels.cache.get(String(req.params.cid));
      if (!c || c.isThread?.() || c.type === ChannelType.GuildCategory) return res.status(404).json({ error: 'そのチャンネルは、ありません' });
      let stale = false;
      if (Date.now() - (fullAt.get(g.id) ?? 0) > 30_000) { try { const present = await loadAllMembers(g); fullAt.set(g.id, Date.now()); sweepLeft(g, present); lastPresent.set(g.id, { ids: new Set(present.keys()), at: Date.now() }); } catch (e) { stale = true; console.warn(`[auditlog] ${g.name ?? g.id}: 全員を読み込めませんでした(${e?.message ?? e})`); } }
      const V = PermissionFlagsBits.ViewChannel, voice = c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice;
      const roles = [...g.roles.cache.values()].filter((r) => c.permissionsFor(r)?.has(V)).sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.id === g.id ? '@everyone(全員)' : r.name, color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : null, admin: r.permissions.has(PermissionFlagsBits.Administrator), managed: !!r.managed, members: r.id === g.id ? g.memberCount : r.members.size }));
      const all = [...g.members.cache.values()].filter((m) => c.permissionsFor(m)?.has(V));
      const members = all.map((m) => ({ id: m.id, name: whoLabel(m, m.id), bot: !!m.user?.bot, owner: g.ownerId === m.id, roles: [...m.roles.cache.values()].filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position).map((r) => r.name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ja')).slice(0, 2000);
      res.json({ channel: { id: c.id, name: c.name, kind: CH_KIND.get(c.type) ?? 'その他', voice }, everyone: roles.some((r) => r.id === g.id), roles, members, memberCount: all.length, memberTotal: g.members.cache.size, stale });
    });
    // 人が、見られるチャンネル(その人の、全部のロールと、個人ごとの設定を、合わせた結果)
    const memberChannels = async (g, qq) => {
      const q = String(qq ?? '').trim().normalize('NFKC');
      if (!q) return { error: 'ユーザー(名前の一部かID)を入れてください', code: 400 };
      const who = await resolveUser(g, q); if (who.error || who.choices) return who;
      const m = g.members.cache.get(who.id) ?? await g.members.fetch(who.id).catch(() => null);
      if (!m) return { error: 'その人は、サーバーに居ません', code: 404 };
      const admin = g.ownerId === m.id || m.permissions.has(PermissionFlagsBits.Administrator);
      return { ...channelsFor(g, m, admin, whoLabel(m, m.id)), owner: g.ownerId === m.id, bot: !!m.user?.bot };
    };
    router.get('/member-channels', async (req, res) => {
      if (!guard(req, res)) return;
      const r = await memberChannels(req.guild, req.query.user); if (r.error) return res.status(r.code ?? 400).json({ error: r.error }); res.json(r);
    });
    router.get('/member-channels.csv', async (req, res) => {
      if (!guard(req, res)) return;
      const r = await memberChannels(req.guild, req.query.user); if (r.error || r.choices) return res.status(r.code ?? 400).json({ error: r.error ?? '人を、1人に絞ってください' });
      const rows = r.groups.flatMap((x) => x.channels.map((c) => [x.name, c.name, c.id, c.kind, c.act ? 'はい' : 'いいえ']));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="member-channels-${r.role.id}.csv"`);
      res.send('\uFEFF' + [['カテゴリ', 'チャンネル', 'ID', '種類', '書ける・投稿できる・参加できる'], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    router.get('/roles/:id/channels.csv', (req, res) => {
      if (!guard(req, res)) return;
      const r = channelsOf(req.guild, String(req.params.id)); if (!r) return res.status(404).json({ error: 'そのロールは、ありません' });
      const rows = r.groups.flatMap((x) => x.channels.map((c) => [x.name, c.name, c.id, c.kind, c.act ? 'はい' : 'いいえ']));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="role-channels-${req.params.id}.csv"`);
      res.send('\uFEFF' + [['カテゴリ', 'チャンネル', 'ID', '種類', '書ける・投稿できる・参加できる'], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    router.get('/roles/:id/members', async (req, res) => {
      if (!guard(req, res)) return;
      const r = await membersOf(req.guild, String(req.params.id)); if (!r) return res.status(404).json({ error: 'そのロールは、ありません' });
      res.json(r);
    });
    router.get('/roles/:id/members.csv', async (req, res) => {
      if (!guard(req, res)) return;
      const r = await membersOf(req.guild, String(req.params.id)); if (!r) return res.status(404).json({ error: 'そのロールは、ありません' });
      const rows = r.members.map((m) => [m.name, m.id, m.bot ? 'BOT' : '', m.joinedAt ? fmtJst(m.joinedAt) : '', m.obtainedAt ? fmtJst(m.obtainedAt) : '', m.roles.join(' / ')]);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="role-${req.params.id}.csv"`);
      res.send('\uFEFF' + [['名前', 'ID', 'BOT', 'サーバーに入った日時(日本時間)', 'ロールを取った日時(日本時間・Lumiの記録)', '持っているロール(位の高い順)'], ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
    });
    // ---- ある人が、どのロールを持っているか ----
    router.get('/member-roles', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, q = String(req.query.user ?? '').trim().normalize('NFKC'); if (!q) return res.status(400).json({ error: '人(名前の一部かID)を入れてください' });
      const who = await resolveUser(g, q); if (who.error) return res.status(who.code ?? 400).json({ error: who.error }); if (who.choices) return res.json(who);
      const m = await g.members.fetch({ user: who.id, force: true }).catch(() => null); // いまの状態を、取り直す
      if (!m) { g.members.cache.delete(who.id); return res.status(404).json({ error: `${who.label} は、サーバーに居ません(抜けたようです)` }); }
      let got = new Map();
      try { got = new Map(db.prepare("SELECT role_id, MIN(at) at FROM role_log WHERE guild_id=? AND user_id=? AND action='add' GROUP BY role_id").all(g.id, who.id).map((x) => [x.role_id, x.at])); } catch { /* 記録が無ければ、空 */ }
      const roles = [...m.roles.cache.values()].filter((r) => r.id !== g.id).sort((a, b) => b.position - a.position).map((r) => ({ id: r.id, name: r.name, color: r.color ? `#${r.color.toString(16).padStart(6, '0')}` : null, obtainedAt: got.get(r.id) ?? null }));
      res.json({ id: m.id, label: whoLabel(m, m.id), bot: !!m.user?.bot, joinedAt: m.joinedTimestamp ?? null, roles });
    });
    router.post('/import', (req, res) => { // 過去の分を、取り込む(運営・オーナー・管理者)
      if (!guard(req, res)) return;
      res.json({ started: importPast(req.guild, { replace: !!req.body?.replace }) });
    });
    // 画面と、CSVで、同じ絞り込みを使う(人: 名前の一部か、ID。実行した人にも、対象の人にも、当てはまる)
    const filterOf = (g, qs) => {
      const q = String(qs.user ?? '').trim().normalize('NFKC').toLowerCase();
      let users = null;
      if (q) users = /^\d{15,25}$/.test(q) ? [q] : [...g.members.cache.values()].filter((m) => [m.displayName, m.user?.username, m.user?.globalName].some((n) => String(n ?? '').normalize('NFKC').toLowerCase().includes(q))).slice(0, 100).map((m) => m.id);
      return { action: qs.action ?? null, channel: qs.channel ?? null, users, from: qs.from ?? null, to: qs.to ?? null, exclude: excludedIds(g), actions: getActions(g.id), cat: qs.cat };
    };
    const withNames = async (g, rows, { force = false } = {}) => {
      // 名前を、最新にする: BOTが覚えている名前は、本人が名前を変えても、古いままのことがある。そこで、一覧に出る人は、Discordから取り直す(同じ人は、10分に1回まで)
      // 対象が「人」の記録だけ、対象も人として探す(ロール・チャンネルの記録の対象は、ロール・チャンネルのID)
      const userTarget = (r) => r.cat === 'member' || r.action === A.MemberRoleUpdate || r.action === A.MessageDelete;
      const ids = [...new Set(rows.flatMap((r) => [r.actor_id, userTarget(r) ? r.target_id : null]).filter((u) => u && /^\d+$/.test(u)))].filter((u) => force || Date.now() - (freshAt.get(`${g.id}:${u}`) ?? 0) > 600_000); // force: 「更新」ボタンのとき
      for (let k = 0; k < ids.length; k += 100) {
        const chunk = ids.slice(k, k + 100);
        try {
          const found = await g.members.fetch({ user: chunk });
          for (const u of chunk) { freshAt.set(`${g.id}:${u}`, Date.now()); if (found.has(u)) gone.delete(`${g.id}:${u}`); else { g.members.cache.delete(u); gone.add(`${g.id}:${u}`); } } // 見つからない人は、サーバーから抜けた人
        } catch { /* 取れなかったときは、抜けたとは、決めない */ }
      }
      // メンバーは「表示名(@ユーザー名)」。ニックネームも表示名もないときは「@ユーザー名」(名前ではなく、アカウントのIDだと分かるように)
      const nm = (u, isUser = true) => { if (!u) return null; const m = isUser ? g.members.cache.get(u) : null; return m ? whoLabel(m, u) : g.roles.cache.get(u)?.name ?? g.channels.cache.get(u)?.name ?? (isUser && gone.has(`${g.id}:${u}`) ? `(サーバーから抜けた人)ID: ${u}` : null); };
      // ロールの付与・剥奪で、内容が空のとき: Lumi が記録している、ロールの付け外し(role_log)から、同じ人・近い時刻のものを探す
      const roleFill = (r) => {
        if (r.action !== A.MemberRoleUpdate || (r.detail && r.detail !== '{}') || !r.target_id) return r.detail; // 「{}」は、内容が、何もなかった記録
        try {
          const got = db.prepare('SELECT role_id, action FROM role_log WHERE guild_id=? AND user_id=? AND at BETWEEN ? AND ?').all(g.id, r.target_id, r.at - 60_000, r.at + 60_000), nameOf = (id) => g.roles.cache.get(id)?.name ?? id;
          const parts = ['add', 'remove'].map((act) => [act, [...new Set(got.filter((x) => x.action === act).map((x) => nameOf(x.role_id)))]]).filter(([, n]) => n.length).map(([act, n]) => `${act === 'add' ? '付与' : '剥奪'}: ${n.join('、')}`);
          return parts.length ? JSON.stringify({ t: parts.join(' / ') }) : '(内容を取得できませんでした)';
        } catch { return '(内容を取得できませんでした)'; }
      };
      return rows.map((r) => ({ ...r, detail: renderDetail(g, roleFill(r)), label: ACTION_LABEL[r.action] ?? '操作', catLabel: CATS[r.cat], actor: nm(r.actor_id), target: nm(r.target_id, userTarget(r)), channel: r.channel_id ? g.channels.cache.get(r.channel_id)?.name ?? null : null }));
    };
    router.get('/list', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, { rows, hasMore } = listEntries(g.id, { ...filterOf(g, req.query), limit: req.query.limit, beforeAt: req.query.before_at ?? null, beforeId: req.query.before_id ?? null });
      res.json({ hasMore, rows: await withNames(g, rows, { force: req.query.fresh === '1' }) });
    });
    // CSVで出力: 画面の絞り込みと同じ条件で、新しい順に、最大 EXPORT_MAX 件
    router.get('/export.csv', async (req, res) => {
      if (!guard(req, res)) return;
      const g = req.guild, f = filterOf(g, req.query), all = []; let cur = {};
      while (all.length < EXPORT_MAX) {
        const { rows, hasMore } = listEntries(g.id, { ...f, limit: 100, ...cur }); all.push(...rows);
        if (!hasMore || !rows.length) break; cur = { beforeAt: rows.at(-1).at, beforeId: rows.at(-1).id };
      }
      const out = await withNames(g, all);
      const head = ['日時(日本時間)', '種類', '操作', '実行した人', '実行した人のID', '対象', '対象のID', 'チャンネル', '内容', '理由'];
      const body = out.map((r) => [fmtJst(r.at), r.catLabel, r.label, r.actor ?? '', r.actor_id ?? '', r.target ?? '', r.target_id ?? '', r.channel ?? '', r.detail ?? '', r.reason ?? '']);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="auditlog-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send('\uFEFF' + [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'); // 先頭の BOM は、Excel で、文字化けしないため
    });
  },
};
