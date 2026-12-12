/**
 * 物価指数: 100% が基準。バイトの給料・お店の値段などを、まとめて上げ下げする。
 * 動かすもの(targets)は、サーバーの管理者が選ぶ。手で変えるか、一定時間ごとに自動で少しずつ動かせる。
 * 計算は「基本の数字 × 指数」を、使う場所で行うだけ(設定そのものは書き換えない)。オフなら、いつも ×1。
 */
export const INDEX_TARGETS = [
  { id: 'work', label: 'バイトの給料(ボーナスも)' },
  { id: 'crime', label: '犯罪・大型犯罪の報酬と罰金' },
  { id: 'beg', label: '乞食でもらえる額' },
  { id: 'shop', label: 'お店の値段' },
  { id: 'pet', label: 'ペットの値段と餌代' },
  { id: 'estate', label: '不動産の値段' },
  { id: 'rent', label: '不動産の家賃と維持費' },
  { id: 'market', label: '闇マーケットの道具の値段' },
  { id: 'bail', label: '保釈金' },
];
const TARGET_IDS = INDEX_TARGETS.map((x) => x.id);
export const INDEX_ABS_MIN = 10, INDEX_ABS_MAX = 1000, HISTORY_MAX = 30;
export const DEFAULT_INDEX = {
  enabled: false, value: 100, targets: ['work', 'shop', 'pet', 'estate', 'market'],
  auto: false, everyHours: 24, step: 5, min: 50, max: 200, lastAt: 0, history: [],
};
const clamp = (v, lo, hi, def) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };

/** 設定を正しい形に直す。指定のない項目は、いまの値のまま。value が変わったら、履歴に残して、時刻を更新する */
export function sanitizeIndex(input, cur = DEFAULT_INDEX, now = Date.now()) {
  const c = { ...DEFAULT_INDEX, ...cur }, i = input ?? {};
  const out = {
    enabled: i.enabled === undefined ? c.enabled : !!i.enabled,
    targets: i.targets === undefined ? c.targets : [...new Set((Array.isArray(i.targets) ? i.targets : []).filter((t) => TARGET_IDS.includes(t)))],
    auto: i.auto === undefined ? c.auto : !!i.auto,
    everyHours: i.everyHours === undefined ? c.everyHours : clamp(i.everyHours, 1, 168, DEFAULT_INDEX.everyHours),
    step: i.step === undefined ? c.step : clamp(i.step, 1, 50, DEFAULT_INDEX.step),
    min: i.min === undefined ? c.min : clamp(i.min, INDEX_ABS_MIN, 100, DEFAULT_INDEX.min),
    max: i.max === undefined ? c.max : clamp(i.max, 100, INDEX_ABS_MAX, DEFAULT_INDEX.max),
    value: i.value === undefined ? c.value : clamp(i.value, INDEX_ABS_MIN, INDEX_ABS_MAX, c.value),
    lastAt: c.lastAt, history: Array.isArray(c.history) ? c.history.slice(-HISTORY_MAX) : [],
  };
  if (out.value !== c.value || i.tick) { out.lastAt = now; out.history = [...out.history, { t: now, v: out.value }].slice(-HISTORY_MAX); }
  return out;
}

/** その分類に、指数がかかる倍率(オフ・対象外なら 1) */
export const indexMul = (s, cat) => { const p = s?.priceIndex; return p?.enabled && p.targets?.includes(cat) ? p.value / 100 : 1; };
/** 数字に指数をかける(0 はそのまま。0 より大きい数は、1 未満にならない) */
export const scaleBy = (s, cat, n) => { const m = indexMul(s, cat); return m === 1 || !n ? n : Math.max(n > 0 ? 1 : 0, Math.round(n * m)); };
export const scaleRange = (s, cat, [a, b]) => [scaleBy(s, cat, a), scaleBy(s, cat, b)];

/** 自動で動かすときの、次の値: ±step% の中でランダムに動き、基準(100)に少し引き戻される。min〜max に収める */
export function nextIndexValue(p, rng = Math.random) {
  const move = (rng() * 2 - 1) * p.step, pull = (100 - p.value) * 0.1;
  return Math.min(p.max, Math.max(p.min, Math.round(p.value * (1 + move / 100) + pull)));
}
export const indexDue = (p, now = Date.now()) => p.enabled && p.auto && now - (p.lastAt || 0) >= p.everyHours * 3600_000;

/** 自動で動かす設定のサーバーを、1分ごとに見て、時間が来ていたら、指数を動かす */
export async function indexTick(client, { getSettings, saveSettings }, now = Date.now()) {
  for (const g of client.guilds.cache.keys()) {
    try {
      const s = getSettings(g), p = s.priceIndex; if (!s.enabled || !indexDue(p, now)) continue;
      saveSettings(g, { priceIndex: { value: nextIndexValue(p), tick: true } }); // 値が同じでも、時刻と履歴は進める
    } catch (e) { console.error(`[priceindex] 失敗 (${g}):`, e.message); }
  }
}
