import { SlashCommandBuilder, EmbedBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { getSettings as ecoSettings, money } from '../economy/settings.js';
import { getSettings, ranking } from './store.js';

const EPH = { flags: MessageFlags.Ephemeral };
const DAY = 86_400_000, JST = 9 * 3600_000;
const MEDAL = ['🥇', '🥈', '🥉'];
const startOfDay = (t) => Math.floor((t + JST) / DAY) * DAY - JST; // 日本時間の0時

/** 期間を決める。date は「2026-12-08」(その日)か「2026-12」(その月)。省略すると、いま(今日・今月) */
export function resolvePeriod(period, date, now = Date.now()) {
  if (period === 'all') return { from: 0, to: Number.MAX_SAFE_INTEGER, label: '今までの全部' };
  const d = new Date(now + JST);
  let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const t = String(date ?? '').trim().normalize('NFKC');
  if (t) {
    const mm = /^(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2})日?)?$/.exec(t);
    if (!mm) return { error: '日付は「2026-12-08」(その日)か「2026-12」(その月)の形で入れてください。' };
    y = Number(mm[1]); m = Number(mm[2]); if (mm[3]) day = Number(mm[3]); else if (period === 'day') return { error: '「1日ごと」では、「2026-12-08」のように、日まで入れてください。' };
    if (m < 1 || m > 12 || day < 1 || day > 31 || y < 2020 || y > 2100) return { error: '日付が正しくありません。' };
  }
  if (period === 'day') {
    const from = Date.UTC(y, m - 1, day) - JST; if (new Date(from + JST).getUTCDate() !== day) return { error: '日付が正しくありません。' };
    return { from, to: from + DAY, label: `${y}年${m}月${day}日` };
  }
  const from = Date.UTC(y, m - 1, 1) - JST, to = Date.UTC(y, m, 1) - JST;
  return { from, to, label: `${y}年${m}月` };
}

/** 基準の時刻(anchor)を含む、日・月の範囲 */
export function periodAt(period, anchor) {
  if (period === 'all') return { from: 0, to: Number.MAX_SAFE_INTEGER, label: '今までの全部' };
  const d = new Date(anchor + JST), y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (period === 'day') { const from = startOfDay(anchor); return { from, to: from + DAY, label: `${y}年${m + 1}月${d.getUTCDate()}日` }; }
  return { from: Date.UTC(y, m, 1) - JST, to: Date.UTC(y, m + 1, 1) - JST, label: `${y}年${m + 1}月` };
}

/** ランキングの画面(埋め込み+ボタン)。ボタンの customId に、状態を全部入れる(メモリに残さない) */
export function rankingView(g, user, { period, kind, anchor, owner }, now = Date.now()) {
  const eco = ecoSettings(g), p = periodAt(period, anchor);
  const r = ranking(g, kind, p.from, p.to, 20);
  const e = new EmbedBuilder().setColor(0xfdd835).setTitle(`${eco.currencyEmoji} スパチャ ${kind === 'from' ? '送った額' : 'もらった額'}ランキング ・ ${p.label}`.slice(0, 256));
  if (!r.rows.length) e.setDescription('この期間は、まだ、スパチャがありません。');
  else {
    const mine = r.all.findIndex((x) => x.user_id === user);
    e.setDescription(r.rows.map((x, k) => `${MEDAL[k] ?? `**${k + 1}.**`} <@${x.user_id}> ・ ${money(eco, x.total)} ・ ${x.n}回`).join('\n')).setFooter({ text: `合計 ${r.sum.toLocaleString()} ・ ${r.count}回${mine >= 20 ? ` ・ あなたは ${mine + 1}位` : ''}` });
  }
  const id = (pp, kk, aa) => `scr:${pp}:${kk}:${aa}:${owner}`;
  const step = (dir) => (period === 'day' ? anchor + dir * DAY : Date.UTC(new Date(anchor + JST).getUTCFullYear(), new Date(anchor + JST).getUTCMonth() + dir, 15) - JST);
  const prev = step(-1), next = step(1), canNext = period !== 'all' && periodAt(period, next).from <= now, canPrev = period !== 'all' && prev > Date.UTC(2020, 0, 1);
  const btn = (cid, label, style = ButtonStyle.Secondary, dis = false) => new ButtonBuilder().setCustomId(cid).setLabel(label).setStyle(style).setDisabled(dis);
  const on = (c) => (c ? ButtonStyle.Success : ButtonStyle.Secondary);
  return {
    embeds: [e], allowedMentions: { parse: [] },
    components: [
      new ActionRowBuilder().addComponents(btn(id('day', kind, now), '1日ごと', on(period === 'day')), btn(id('month', kind, now), '月ごと', on(period === 'month')), btn(id('all', kind, now), '今までの全部', on(period === 'all'))),
      new ActionRowBuilder().addComponents(btn(id(period, 'to', anchor), 'もらった額', on(kind === 'to')), btn(id(period, 'from', anchor), '送った額', on(kind === 'from'))),
      new ActionRowBuilder().addComponents(btn(id(period, kind, prev), period === 'month' ? '◀ 前の月' : '◀ 前の日', ButtonStyle.Secondary, !canPrev), btn(id(period, kind, next), period === 'month' ? '次の月 ▶' : '次の日 ▶', ButtonStyle.Secondary, !canNext), btn(id(period, kind, now), period === 'month' ? '今月' : '今日', ButtonStyle.Primary, period === 'all')),
    ],
  };
}

export const superchatRankingCommand = {
  data: new SlashCommandBuilder().setName('superchat-ranking').setDescription('スパチャのランキング(1日ごと・月ごと・今までの全部)。ボタンで切り替えられます').setDMPermission(false)
    .addStringOption((o) => o.setName('period').setDescription('最初に出す期間(省略すると、今月)').addChoices({ name: '1日ごと', value: 'day' }, { name: '月ごと', value: 'month' }, { name: '今までの全部', value: 'all' }))
    .addStringOption((o) => o.setName('type').setDescription('最初に出す種類(省略すると、もらった額)').addChoices({ name: 'もらった額', value: 'to' }, { name: '送った額', value: 'from' }))
    .addStringOption((o) => o.setName('date').setDescription('最初に見る日・月(例: 2026-12-08 / 2026-12)。省略すると、今日・今月'))
    .addBooleanOption((o) => o.setName('public').setDescription('全員に見せる(省略すると、自分だけ)')),
  async execute(i) {
    const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
    if (!eco.enabled || !s.enabled) return i.reply({ content: 'このサーバーでは、スパチャが使えません。', ...EPH });
    const period = i.options.getString('period') ?? 'month', kind = i.options.getString('type') ?? 'to', pub = !!i.options.getBoolean('public');
    const p = resolvePeriod(period, i.options.getString('date'));
    if (p.error) return i.reply({ content: p.error, ...EPH });
    await i.reply({ ...rankingView(g, i.user.id, { period, kind, anchor: period === 'all' ? Date.now() : p.from + 1, owner: i.user.id }), ...(pub ? {} : EPH) });
  },
};

/** ランキングのボタン(id: scr)。画面を出した本人だけが、切り替えられる */
export const superchatRankingComponent = {
  id: 'scr',
  async execute(i) {
    const [, period, kind, anchor, owner] = i.customId.split(':');
    if (!['day', 'month', 'all'].includes(period) || !['to', 'from'].includes(kind) || !Number.isSafeInteger(Number(anchor))) return i.reply({ content: 'この画面は、使えません。', ...EPH });
    if (owner !== i.user.id) return i.reply({ content: 'これは、ほかの人の画面です。自分で `/superchat-ranking` を使ってください。', ...EPH });
    const eco = ecoSettings(i.guildId);
    if (!eco.enabled || !getSettings(i.guildId).enabled) return i.update({ content: 'いま、スパチャは、使えません。', embeds: [], components: [] });
    await i.update(rankingView(i.guildId, i.user.id, { period, kind, anchor: Number(anchor), owner }));
  },
};
