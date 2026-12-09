import { SlashCommandBuilder, EmbedBuilder, MessageFlags } from 'discord.js';
import { db } from '../../core/db.js';
import { getSettings as ecoSettings, money } from '../economy/settings.js';
import { ensureAccount, addTreasury } from '../economy/ledger.js';
import { addWallet, jailLeft, peek, audit } from '../economy/db.js';
import { getSettings, tierOf, addLog } from './store.js';

const EPH = { flags: MessageFlags.Ephemeral };
const refuse = (i, content) => i.reply({ content, ...EPH });

/** 送る側から引き、受け取る側へ渡す(手数料は、予算がオンなら予算へ、オフなら消える)。足りなければ false */
export function sendSuperchat(g, from, to, amount, fee, eco) {
  db.exec('BEGIN');
  try {
    if (!addWallet(g, from, -amount)) { db.exec('ROLLBACK'); return false; }
    addWallet(g, to, amount - fee);
    if (fee > 0 && eco.budgetEnabled) addTreasury(g, fee);
    db.exec('COMMIT'); return true;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const superchatCommand = {
  data: new SlashCommandBuilder().setName('superchat').setDescription('コインを添えて、目立つメッセージを送ります(スパチャ)').setDMPermission(false)
    .addUserOption((o) => o.setName('user').setDescription('送る相手').setRequired(true))
    .addIntegerOption((o) => o.setName('amount').setDescription('金額').setRequired(true).setMinValue(1).setMaxValue(1_000_000_000))
    .addStringOption((o) => o.setName('message').setDescription('メッセージ(省略できます)').setMaxLength(200)),
  async execute(i) {
    const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
    if (!eco.enabled) return refuse(i, 'このサーバーでは、通貨機能がオフです。');
    if (!s.enabled) return refuse(i, 'このサーバーでは、スパチャがオフです。管理者が、ダッシュボードの「スパチャ」でオンにできます。');
    const to = i.options.getUser('user', true), amount = i.options.getInteger('amount', true);
    const msg = (i.options.getString('message') ?? '').replace(/\s+/g, ' ').trim().slice(0, s.maxMessage);
    if (to.bot) return refuse(i, 'BOTには送れません。');
    if (to.id === i.user.id) return refuse(i, '自分には送れません。');
    if (amount < s.minAmount || amount > s.maxAmount) return refuse(i, `送れるのは、${money(eco, s.minAmount)} 〜 ${money(eco, s.maxAmount)} です。`);
    if (jailLeft(g, i.user.id)) return refuse(i, '留置場にいる間は、送れません。');
    ensureAccount(g, i.user.id, eco); ensureAccount(g, to.id, eco);
    const w = peek(g, i.user.id).wallet;
    if (w < amount) return refuse(i, `手持ちが足りません。(手持ち ${money(eco, Math.max(0, w))})\n-# 銀行にあるお金は、/withdraw で引き出せます`);
    const fee = Math.floor(amount * s.feePct / 100);
    if (!sendSuperchat(g, i.user.id, to.id, amount, fee, eco)) return refuse(i, '手持ちが足りません。');
    addLog(g, i.user.id, to.id, amount, fee, msg);
    audit(g, { id: i.user.id, name: i.member?.displayName ?? i.user.username }, to.id, 'スパチャ', amount, `手数料 ${fee} / /superchat`);
    const tier = tierOf(s, amount);
    const e = new EmbedBuilder().setColor(parseInt(tier.color.slice(1), 16))
      .setAuthor({ name: i.member?.displayName ?? i.user.username, iconURL: i.user.displayAvatarURL?.() })
      .setTitle(`${eco.currencyEmoji} ${amount.toLocaleString()}${tier.label ? ` ・ ${tier.label}` : ''}`)
      .setDescription(`<@${to.id}> へ${msg ? `\n\n**${msg.replace(/([*_~`>|\\])/g, '\\$1')}**` : ''}`);
    const post = { embeds: [e], allowedMentions: { users: [to.id] } };
    let sent = false;
    const ch = s.channelId ? i.guild.channels.cache.get(s.channelId) : null;
    if (ch?.isTextBased?.() && ch.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
      try { await ch.send(post); sent = true; } catch { /* 送れなければ、このチャンネルに */ }
    }
    if (sent) await i.reply({ content: `✅ <@${to.id}> に ${money(eco, amount)} を送りました(手数料 ${money(eco, fee)})。\n-# あなたの手持ち: ${money(eco, peek(g, i.user.id).wallet)}`, allowedMentions: { parse: [] }, ...EPH });
    else await i.reply(post);
  },
};
