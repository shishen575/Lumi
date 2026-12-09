import { SlashCommandBuilder, EmbedBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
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

/** お金を動かして、記録して、表示するメッセージを作る。失敗したら { error }。成功したら { post, channelSent, line } */
async function doSend(i, to, amount, rawMsg) {
  const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
  if (!eco.enabled) return { error: 'このサーバーでは、通貨機能がオフです。' };
  if (!s.enabled) return { error: 'このサーバーでは、スパチャがオフです。管理者が、ダッシュボードの「スパチャ」でオンにできます。' };
  const msg = String(rawMsg ?? '').replace(/\s+/g, ' ').trim().slice(0, s.maxMessage);
  if (!to || to.bot) return { error: 'BOTには送れません。' };
  if (to.id === i.user.id) return { error: '自分には送れません。' };
  if (!Number.isSafeInteger(amount) || amount < s.minAmount || amount > s.maxAmount) return { error: `送れるのは、${money(eco, s.minAmount)} 〜 ${money(eco, s.maxAmount)} です。` };
  if (jailLeft(g, i.user.id)) return { error: '留置場にいる間は、送れません。' };
  ensureAccount(g, i.user.id, eco); ensureAccount(g, to.id, eco);
  const w = peek(g, i.user.id).wallet;
  if (w < amount) return { error: `手持ちが足りません。(手持ち ${money(eco, Math.max(0, w))})\n-# 銀行にあるお金は、/withdraw で引き出せます` };
  const fee = Math.floor(amount * s.feePct / 100);
  if (!sendSuperchat(g, i.user.id, to.id, amount, fee, eco)) return { error: '手持ちが足りません。' };
  addLog(g, i.user.id, to.id, amount, fee, msg);
  audit(g, { id: i.user.id, name: i.member?.displayName ?? i.user.username }, to.id, 'スパチャ', amount, `手数料 ${fee} / スパチャ`);
  const tier = tierOf(s, amount);
  const e = new EmbedBuilder().setColor(parseInt(tier.color.slice(1), 16))
    .setAuthor({ name: i.member?.displayName ?? i.user.username, iconURL: i.user.displayAvatarURL?.() })
    .setTitle(`${eco.currencyEmoji} ${amount.toLocaleString()}${tier.label ? ` ・ ${tier.label}` : ''}`)
    .setDescription(`<@${to.id}> へ${msg ? `\n\n**${msg.replace(/([*_~`>|\\])/g, '\\$1')}**` : ''}`);
  const post = { embeds: [e], allowedMentions: { users: [to.id] } };
  let channelSent = false;
  const ch = s.channelId ? i.guild.channels.cache.get(s.channelId) : null;
  if (ch?.isTextBased?.() && ch.permissionsFor(i.guild.members.me)?.has(['ViewChannel', 'SendMessages', 'EmbedLinks'])) {
    try { await ch.send(post); channelSent = true; } catch { /* 送れなければ、このチャンネルに */ }
  }
  return { post, channelSent, line: `✅ <@${to.id}> に ${money(eco, amount)} を送りました(手数料 ${money(eco, fee)})。\n-# あなたの手持ち: ${money(eco, peek(g, i.user.id).wallet)}` };
}

export const superchatCommand = {
  data: new SlashCommandBuilder().setName('superchat').setDescription('コインを添えて、目立つメッセージを送ります(スパチャ)。相手と金額を省くと、ボタンで選ぶ画面が出ます').setDMPermission(false)
    .addUserOption((o) => o.setName('user').setDescription('送る相手(省略すると、ボタンで選ぶ画面)'))
    .addIntegerOption((o) => o.setName('amount').setDescription('金額(省略すると、ボタンで選ぶ画面)').setMinValue(1).setMaxValue(1_000_000_000))
    .addStringOption((o) => o.setName('message').setDescription('メッセージ(省略できます)').setMaxLength(200))
    .addBooleanOption((o) => o.setName('public').setDescription('ボタンで選ぶ画面を、全員に見せる(省略すると、自分だけ)')),
  async execute(i) {
    const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
    if (!eco.enabled) return refuse(i, 'このサーバーでは、通貨機能がオフです。');
    if (!s.enabled) return refuse(i, 'このサーバーでは、スパチャがオフです。管理者が、ダッシュボードの「スパチャ」でオンにできます。');
    const to = i.options.getUser('user'), amount = i.options.getInteger('amount'), message = i.options.getString('message'), pub = !!i.options.getBoolean('public');
    if (to && amount) { // 相手と金額が決まっているときは、そのまま送る
      const r = await doSend(i, to, amount, message);
      if (r.error) return refuse(i, r.error);
      if (r.channelSent) return i.reply({ content: r.line, allowedMentions: { parse: [] }, ...EPH });
      return i.reply(r.post);
    }
    const st = { owner: i.user.id, to: to?.id ?? null, toName: to ? to.globalName ?? to.username : null, amount: amount ?? null, message: message ?? '' };
    const sent = await i.reply({ ...screen(st, eco, s), ...(pub ? {} : EPH), fetchReply: true });
    screens.set(sent.id, { ...st, at: Date.now() });
    sweep();
  },
};

/* ================= ボタンで選ぶ画面 ================= */
const screens = new Map(); // メッセージID → { owner, to, toName, amount, message, at }(メモリだけ。15分で消える)
const KEEP = 15 * 60_000;
const sweep = () => { const t = Date.now(); for (const [k, v] of screens) if (t - v.at > KEEP) screens.delete(k); };

function screen(st, eco, s) {
  const amounts = [...new Set([s.minAmount, ...s.tiers.map((t) => t.min)])].filter((n) => n >= s.minAmount && n <= s.maxAmount).sort((a, b) => a - b).slice(0, 5);
  const ready = !!st.to && !!st.amount;
  const e = new EmbedBuilder().setColor(st.amount ? parseInt(tierOf(s, st.amount).color.slice(1), 16) : 0x6d5dfc).setTitle(`${eco.currencyEmoji} スパチャを送る`)
    .setDescription([`相手: ${st.to ? `<@${st.to}>` : '(まだ選んでいません)'}`, `金額: ${st.amount ? money(eco, st.amount) : '(まだ選んでいません)'}${st.amount && s.feePct ? ` ・ 手数料 ${s.feePct}%` : ''}`, `メッセージ: ${st.message ? `**${st.message.replace(/([*_~`>|\\])/g, '\\$1')}**` : '(なし)'}`, '', `-# 金額は ${money(eco, s.minAmount)} 〜 ${money(eco, s.maxAmount)}`].join('\n'));
  const rows = [
    new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('sc:to').setPlaceholder(st.to ? '相手を選び直す' : '送る相手を選ぶ').setMinValues(1).setMaxValues(1)),
    ...(amounts.length ? [new ActionRowBuilder().addComponents(amounts.map((n) => new ButtonBuilder().setCustomId(`sc:a:${n}`).setLabel(n.toLocaleString()).setStyle(n === st.amount ? ButtonStyle.Success : ButtonStyle.Secondary)))] : []),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('sc:edit').setLabel('金額・メッセージを入力').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('sc:send').setLabel('送る').setEmoji('💸').setStyle(ButtonStyle.Primary).setDisabled(!ready),
      new ButtonBuilder().setCustomId('sc:cancel').setLabel('やめる').setStyle(ButtonStyle.Danger)),
  ];
  return { embeds: [e], components: rows, allowedMentions: { parse: [] } };
}

/** 画面のボタン・相手の選択・入力(id: sc)。画面を作った本人だけが、操作できる */
export const superchatComponent = {
  id: 'sc',
  async execute(i) {
    const g = i.guildId, eco = ecoSettings(g), s = getSettings(g);
    const [, kind, arg] = i.customId.split(':');
    const st = screens.get(i.message?.id);
    if (!st || Date.now() - st.at > KEEP) return refuse(i, 'この画面は、古くなりました。もう一度 `/superchat` を使ってください。');
    if (st.owner !== i.user.id) return refuse(i, 'これは、ほかの人の画面です。自分で `/superchat` を使ってください。');
    if (!eco.enabled || !s.enabled) return refuse(i, 'いま、スパチャは、使えません。');
    st.at = Date.now();
    const redraw = (x) => x.update(screen(st, eco, s));
    if (kind === 'cancel') { screens.delete(i.message.id); return i.update({ content: 'やめました。', embeds: [], components: [] }); }
    if (kind === 'to') {
      const to = i.users.first();
      if (!to || to.bot) return refuse(i, 'BOTには送れません。');
      if (to.id === i.user.id) return refuse(i, '自分には送れません。');
      st.to = to.id; st.toName = to.globalName ?? to.username; return redraw(i);
    }
    if (kind === 'a') { st.amount = Number(arg); return redraw(i); }
    if (kind === 'edit') {
      const modal = new ModalBuilder().setCustomId('sc:m').setTitle('金額とメッセージ')
        .addComponents(
          new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('amount').setLabel(`金額(${s.minAmount.toLocaleString()} 〜 ${s.maxAmount.toLocaleString()})`.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(12).setValue(st.amount ? String(st.amount) : '').setPlaceholder(String(s.minAmount))),
          ...(s.maxMessage > 0 ? [new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('message').setLabel('メッセージ(省略できます)').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(Math.min(200, s.maxMessage)).setValue(st.message.slice(0, Math.min(200, s.maxMessage))))] : []));
      return i.showModal(modal);
    }
    if (kind === 'm') {
      const raw = i.fields.getTextInputValue('amount').replace(/[,\s、，]/g, '').normalize('NFKC');
      if (raw) {
        const n = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < 1) return refuse(i, '金額は、1以上の整数で入れてください。');
        st.amount = n;
      }
      try { st.message = i.fields.getTextInputValue('message').replace(/\s+/g, ' ').trim().slice(0, s.maxMessage); } catch { /* メッセージ欄が、ないとき */ }
      return redraw(i);
    }
    if (kind === 'send') {
      if (!st.to || !st.amount) return refuse(i, '相手と金額を、選んでください。');
      const to = await i.client.users.fetch(st.to).catch(() => null);
      const r = await doSend(i, to, st.amount, st.message);
      if (r.error) return refuse(i, r.error); // 画面は、そのまま残す(金額などを直せる)
      screens.delete(i.message.id);
      const priv = !!i.message.flags?.has?.(MessageFlags.Ephemeral); // 全員に見える画面では、手持ちは、載せない
      await i.update({ content: priv ? r.line : r.line.split('\n')[0], embeds: [], components: [], allowedMentions: { parse: [] } });
      if (!r.channelSent) { // 表示するチャンネルが決まっていないときは、この画面のチャンネルに出す
        try { await i.channel.send(r.post); } catch { await i.followUp(r.post).catch(() => {}); }
      }
    }
  },
};
