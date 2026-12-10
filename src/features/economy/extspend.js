import { db, migrate } from '../../core/db.js';
import { addWallet, audit, peek } from './db.js';
import { addTreasury } from './ledger.js';
import { getSettings } from './settings.js';

/**
 * 外の連携(discord-party など)からの、残高の確認・引き落とし・取り消し。
 * 残高を増やすのは、「自分が引き落とした額を、10分以内に、1回だけ返す」ときだけ。
 * お金の出し入れと、記録(eco_ext_spend・操作の記録)は、1つのトランザクションでまとめて行う。
 */
migrate(`CREATE TABLE IF NOT EXISTS eco_ext_spend (
  integration_id TEXT NOT NULL, key TEXT NOT NULL, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
  amount INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL, refunded_at INTEGER,
  wallet_after INTEGER,   -- 引き落とした直後の手持ち(同じ key の再送に、最初の結果をそのまま返すため)
  PRIMARY KEY (integration_id, key)
)`);
migrate('CREATE INDEX IF NOT EXISTS idx_eco_ext_spend_user ON eco_ext_spend (guild_id, user_id, created_at)');

export const DEFAULT_MAX_SPEND = 5000, DEFAULT_DAILY = 20000, REFUND_MS = 10 * 60_000, DAY_MS = 86_400_000, KEEP_MS = 30 * DAY_MS;
export const isKey = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(s);
/** 設定の値(数字・空欄・null)から、上限を決める。空欄・0以下・数字でないものは、既定値 */
export const limitOf = (v, def) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? n : def; };
export const cleanReason = (r) => String(r ?? '').replace(/[\r\n<>@`]/g, '').trim().slice(0, 60);

const hasAccount = (g, u) => !!db.prepare('SELECT 1 FROM eco_accounts WHERE guild_id=? AND user_id=?').get(g, u);
/** 直近24時間に、引き落とした合計(取り消したものは、除く) */
export const spentToday = (g, u, now = Date.now()) => db.prepare('SELECT COALESCE(SUM(amount),0) s FROM eco_ext_spend WHERE guild_id=? AND user_id=? AND created_at>? AND refunded_at IS NULL').get(g, u, now - DAY_MS).s;

/** 残高の確認。口座は作らない。手持ちだけを返す */
export function balanceOf(g, u, limits, now = Date.now()) {
  const eco = getSettings(g);
  const exists = hasAccount(g, u);
  return { exists, wallet: exists ? peek(g, u).wallet : 0, currency: { name: eco.currencyName, emoji: eco.currencyEmoji }, limits: { maxSpend: limits.maxSpend, dailyLeft: Math.max(0, limits.daily - spentToday(g, u, now)) } };
}

/** 引き落とし。{ status, body } を返す(状態の確認から更新まで、同期で行う) */
export function spend({ integrationId, integrationName, guildId: g, userId: u, amount, reason, key, maxSpend, daily }, now = Date.now()) {
  const eco = getSettings(g);
  if (!eco.enabled) return { status: 409, body: { error: 'economy_disabled' } };
  const old = db.prepare('SELECT * FROM eco_ext_spend WHERE integration_id=? AND key=?').get(integrationId, key);
  if (old) {
    if (old.user_id !== u || old.amount !== amount || old.guild_id !== g) return { status: 409, body: { error: 'key_conflict' } };
    return { status: 200, body: { ok: true, spent: old.amount, wallet: old.wallet_after ?? peek(g, u).wallet, key, already: true } };
  }
  if (amount > maxSpend) return { status: 422, body: { error: 'over_limit', limit: maxSpend } };
  const left = Math.max(0, daily - spentToday(g, u, now));
  if (amount > left) return { status: 422, body: { error: 'daily_limit', left } };
  db.exec('BEGIN');
  try {
    if (!addWallet(g, u, -amount)) { db.exec('ROLLBACK'); return { status: 402, body: { error: 'insufficient', wallet: Math.max(0, peek(g, u).wallet) } }; } // 借金の設定に関係なく、残高を超える分は、引かない
    if (eco.budgetEnabled) addTreasury(g, amount);
    const wallet = peek(g, u).wallet;
    db.prepare('INSERT INTO eco_ext_spend (integration_id,key,guild_id,user_id,amount,reason,created_at,wallet_after) VALUES (?,?,?,?,?,?,?,?)').run(integrationId, key, g, u, amount, reason || null, now, wallet);
    audit(g, { id: integrationId, name: `連携: ${integrationName}` }, u, '連携による引き落とし', amount, `手持ち ${wallet + amount} → ${wallet} / ${reason || '(理由なし)'} (key: ${key})`);
    db.exec('COMMIT');
    return { status: 200, body: { ok: true, spent: amount, wallet, key } };
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* すでに終わっている */ } throw e; }
}

/** 取り消し(返金)。自分が引き落とした key だけ・10分以内・1回だけ */
export function refund({ integrationId, integrationName, guildId: g, key }, now = Date.now()) {
  const row = db.prepare('SELECT * FROM eco_ext_spend WHERE integration_id=? AND key=? AND guild_id=?').get(integrationId, key, g);
  if (!row) return { status: 404, body: { error: 'not found' } };
  if (row.refunded_at) return { status: 200, body: { ok: true, already: true } };
  if (now - row.created_at > REFUND_MS) return { status: 410, body: { error: 'expired' } };
  const eco = getSettings(g);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR IGNORE INTO eco_accounts (guild_id,user_id,wallet,created_at) VALUES (?,?,0,?)').run(g, row.user_id, now);
    addWallet(g, row.user_id, row.amount);
    if (eco.budgetEnabled) addTreasury(g, -row.amount); // 予算は、0未満にならない(足りなくても、全額を返す)
    db.prepare('UPDATE eco_ext_spend SET refunded_at=? WHERE integration_id=? AND key=?').run(now, integrationId, key);
    const wallet = peek(g, row.user_id).wallet;
    audit(g, { id: integrationId, name: `連携: ${integrationName}` }, row.user_id, '連携による返金', row.amount, `手持ち ${wallet - row.amount} → ${wallet} / ${row.reason || '(理由なし)'} (key: ${key})`);
    db.exec('COMMIT');
    return { status: 200, body: { ok: true, refunded: row.amount, wallet } };
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* すでに終わっている */ } throw e; }
}

/** 30日より古い記録を消す(起動時と、1日1回) */
export function pruneExtSpend(now = Date.now()) {
  const n = db.prepare('DELETE FROM eco_ext_spend WHERE created_at<?').run(now - KEEP_MS).changes;
  if (n) console.log(`[extspend] 30日より古い連携の引き落とし記録を ${n}件 消しました`);
  return n;
}
