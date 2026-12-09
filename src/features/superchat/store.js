import { db, migrate, getKV, setKV } from '../../core/db.js';

migrate(`CREATE TABLE IF NOT EXISTS superchat_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, from_id TEXT NOT NULL, to_id TEXT NOT NULL,
  amount INTEGER NOT NULL, fee INTEGER NOT NULL DEFAULT 0, message TEXT, at INTEGER NOT NULL)`);
migrate('CREATE INDEX IF NOT EXISTS idx_superchat_log ON superchat_log (guild_id, at DESC)');

/** 金額の段階(YouTubeのスーパーチャットのように、金額で色が変わる)。min 以上で、いちばん大きい段階が使われる */
export const DEFAULT_TIERS = [
  { min: 1, label: '', color: '#1e88e5' },
  { min: 50000, label: '', color: '#00bfa5' },
  { min: 100000, label: '', color: '#7cb342' },
  { min: 500000, label: '', color: '#fdd835' },
  { min: 1000000, label: '', color: '#fb8c00' },
  { min: 5000000, label: '', color: '#e53935' },
];
export const DEFAULTS = { enabled: false, channelId: null, feePct: 5, minAmount: 10000, maxAmount: 100_000_000, maxMessage: 100, tiers: DEFAULT_TIERS };

const int = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
export function sanitize(b, old = DEFAULTS) {
  const tiers = Array.isArray(b.tiers) ? b.tiers.slice(0, 10).map((t) => ({ min: int(t?.min, 1, 1_000_000_000, 1), label: String(t?.label ?? '').slice(0, 20), color: /^#[0-9a-f]{6}$/i.test(t?.color) ? t.color : '#1e88e5' })).sort((a, c) => a.min - c.min) : old.tiers;
  const minAmount = int(b.minAmount, 1, 1_000_000_000, old.minAmount);
  return {
    enabled: b.enabled === undefined ? !!old.enabled : !!b.enabled,
    channelId: b.channelId === undefined ? old.channelId : (/^\d{15,25}$/.test(String(b.channelId)) ? String(b.channelId) : null),
    feePct: int(b.feePct, 0, 50, old.feePct), minAmount,
    maxAmount: Math.max(minAmount, int(b.maxAmount, 1, 1_000_000_000, old.maxAmount)),
    maxMessage: int(b.maxMessage, 0, 200, old.maxMessage),
    tiers: tiers.length ? tiers : DEFAULT_TIERS,
  };
}
export const getSettings = (g) => ({ ...DEFAULTS, ...getKV(g, 'superchat', {}) });
export const setSettings = (g, b) => { const s = sanitize(b, getSettings(g)); setKV(g, 'superchat', s); return s; };
export const tierOf = (s, amount) => [...s.tiers].reverse().find((t) => amount >= t.min) ?? s.tiers[0];

export const addLog = (g, from, to, amount, fee, message) => db.prepare('INSERT INTO superchat_log (guild_id,from_id,to_id,amount,fee,message,at) VALUES (?,?,?,?,?,?,?)').run(g, from, to, amount, fee, message || null, Date.now());
export const recentLog = (g, n = 50) => db.prepare('SELECT * FROM superchat_log WHERE guild_id=? ORDER BY id DESC LIMIT ?').all(g, n);
export const totals = (g) => db.prepare('SELECT COUNT(*) n, COALESCE(SUM(amount),0) amount, COALESCE(SUM(fee),0) fee FROM superchat_log WHERE guild_id=?').get(g);

/** ランキング: kind は 'to'(もらった額) か 'from'(送った額)。from〜to(ミリ秒。to は含まない)。金額は、送った人が払った額で数える */
export function ranking(g, kind, from, to, limit = 20) {
  const col = kind === 'from' ? 'from_id' : 'to_id';
  const rows = db.prepare(`SELECT ${col} AS user_id, SUM(amount) AS total, COUNT(*) AS n FROM superchat_log WHERE guild_id=? AND at>=? AND at<? GROUP BY ${col} ORDER BY total DESC, n DESC, MIN(at) ASC`).all(g, from, to);
  return { rows: rows.slice(0, limit), all: rows, sum: rows.reduce((a, r) => a + r.total, 0), count: rows.reduce((a, r) => a + r.n, 0) };
}
