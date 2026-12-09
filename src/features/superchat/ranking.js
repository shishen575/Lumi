import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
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

export const superchatRankingCommand = {
  data: new SlashCommandBuilder().setName('superchat-ranking').setDescription('スパチャのランキング(1日ごと・月ごと・今までの全部)').setDMPermission(false)
    .addStringOption((o) => o.setName('period').setDescription('期間(省略すると、今月)').addChoices({ name: '1日ごと', value: 'day' }, { name: '月ごと', value: 'month' }, { name: '今までの全部', value: 'all' }))
    .addStringOption((o) => o.setName('type').setDescription('何のランキングか(省略すると、もらった額)').addChoices({ name: 'もらった額', value: 'to' }, { name: '送った額', value: 'from' }))
    .addStringOption((o) => o.setName('date').setDescription('見る日・月(例: 2026-12-08 / 2026-12)。省略すると、今日・今月'))
    .addBooleanOption((o) => o.setName('public').setDescription('全員に見せる(省略すると、自分だけ)')),
  async execute(i) {
    const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
    if (!eco.enabled || !s.enabled) return i.reply({ content: 'このサーバーでは、スパチャが使えません。', ...EPH });
    const period = i.options.getString('period') ?? 'month', kind = i.options.getString('type') ?? 'to', pub = !!i.options.getBoolean('public');
    const p = resolvePeriod(period, i.options.getString('date'));
    if (p.error) return i.reply({ content: p.error, ...EPH });
    const r = ranking(g, kind, p.from, p.to, 20);
    const title = `${eco.currencyEmoji} スパチャ ${kind === 'from' ? '送った額' : 'もらった額'}ランキング ・ ${p.label}`;
    const e = new EmbedBuilder().setColor(0xfdd835).setTitle(title.slice(0, 256));
    if (!r.rows.length) e.setDescription('この期間は、まだ、スパチャがありません。');
    else {
      const lines = r.rows.map((x, k) => `${MEDAL[k] ?? `**${k + 1}.**`} <@${x.user_id}> ・ ${money(eco, x.total)} ・ ${x.n}回`);
      const mine = r.all.findIndex((x) => x.user_id === i.user.id);
      e.setDescription(lines.join('\n')).setFooter({ text: `合計 ${r.sum.toLocaleString()} ・ ${r.count}回${mine >= 20 ? ` ・ あなたは ${mine + 1}位` : ''}` });
    }
    await i.reply({ embeds: [e], allowedMentions: { parse: [] }, ...(pub ? {} : EPH) });
  },
};
