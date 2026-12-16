import { EmbedBuilder } from 'discord.js';
import { getKV } from '../../core/db.js';
import { postBoard as post, boardDue, updatedLine } from './board.js';
import { getSettings } from './settings.js';
import { marketNow } from './stockmarket.js';
import { companyOf, trendArrow } from './stocks.js';

export const BOARD_INTERVALS = [5, 10, 30, 60, 180, 360, 720, 1440]; // 分

/** 会社ひとつの、24時間の株価を、折れ線グラフにする画像のURL(Discordが、画像を取りに行く)。上がっていれば緑、下がっていれば赤。実際の株価で、縦軸は動きが大きく見えるように、最安〜最高に合わせる */
export function chartUrl(c, r) {
  const labels = r.spark.map((_, k) => (k === 23 ? 'now' : k % 6 === 0 ? `-${23 - k}h` : ''));
  const data = r.spark.map((v) => Math.max(1, Math.round(v))), up = r.change >= 0, col = up ? '#2ecc71' : '#e74c3c';
  const lo = Math.min(...data), hi = Math.max(...data), pad = Math.max(1, Math.round((hi - lo) * 0.15));
  // URLが長いと、メッセージが大きくなりすぎるので、必要なものだけ(タイトルは、本文に書く。色は線だけ)
  const cfg = { type: 'line', data: { labels, datasets: [{ data, borderColor: col, fill: false, pointRadius: 0, lineTension: 0.2 }] }, options: { legend: { display: false }, scales: { yAxes: [{ ticks: { min: Math.max(0, lo - pad), max: hi + pad } }] } } };
  return `https://quickchart.io/chart?bkg=%23ffffff&w=520&h=200&c=${encodeURIComponent(JSON.stringify(cfg))}`;
}

/** 株ごとのグラフ(会社ごとに、ひとつずつ。Discordの1通は、10個まで。会社が多いときは、最後の1つに、残りの値段だけを書く) */
/** group: 'all' = 全部 / 'stock' = 株だけ / 'crypto' = 仮想通貨だけ */
export function boardEmbeds(s, g, now = Date.now(), group = 'all') {
  const rows = marketNow(s, g, now).filter((r) => group === 'all' || (group === 'crypto') === !!r.company.crypto), cur = (x) => Math.max(1, Math.round(x)).toLocaleString();
  const line = (r) => { const c = companyOf(s, r.company), pct = r.change * 100; return `${c.emoji} **${c.ticker}** ${c.name} — **${cur(r.price)}** ${s.currencyEmoji} ${trendArrow(r.change)} ${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`; };
  const shown = rows;
  const embeds = shown.map((r, i) => {
    const c = companyOf(s, r.company), pct = r.change * 100;
    const e = new EmbedBuilder().setColor(r.change >= 0 ? 0x2ecc71 : 0xe74c3c).setImage(chartUrl(c, r))
      .setDescription(`${i === 0 ? updatedLine(now) + '\n\n' : ''}${line(r)}\n最高 **${cur(r.hi)}** ・ 最安 **${cur(r.lo)}**`);
    if (i === 0) e.setTitle(group === 'crypto' ? '🪙 仮想通貨ボード' : '📈 株価ボード');
    if (i === shown.length - 1) e.setFooter({ text: '24時間の値動き ・ 売買は /stock' });
    return e;
  });
  return embeds;
}
/** 1通に入れる、グラフ付きの埋め込みの、JSONの大きさの上限(Discordは、1通 6000文字ぐらいまで。画像のURLが長いので、少なめに分ける) */
const MAX_JSON = 5000;
/** 埋め込みを、大きさを見ながら、何通かに分ける(1通は、10個まで) */
export function chunkEmbeds(embeds) {
  const out = []; let cur = [], size = 0;
  for (const e of embeds) {
    const n = JSON.stringify(e.toJSON()).length;
    if (cur.length && (size + n > MAX_JSON || cur.length >= 10)) { out.push({ embeds: cur }); cur = []; size = 0; }
    cur.push(e); size += n;
  }
  if (cur.length) out.push({ embeds: cur });
  return out;
}

/** ボードを、決めたチャンネルの、一番下に出す。「最新だけ残す」なら、前のメッセージは書き換えるか、消す */
export async function postBoard(client, g, now = Date.now()) {
  const s = getSettings(g); if (!s.stocksEnabled || !s.stockChannelId) return false;
  const embeds = boardEmbeds(s, g, now, s.cryptoChannelId ? 'stock' : 'all'); // 仮想通貨のチャンネルが決まっていれば、株だけを、ここに出す
  return embeds.length ? post(client, g, 'stock', s.stockChannelId, chunkEmbeds(embeds), { replace: s.stockBoardEdit, now }) : false;
}
/** 仮想通貨のボード(仮想通貨のチャンネルが決まっているときだけ) */
export async function postCryptoBoard(client, g, now = Date.now()) {
  const s = getSettings(g); if (!s.stocksEnabled || !s.cryptoChannelId) return false;
  const embeds = boardEmbeds(s, g, now, 'crypto'); if (!embeds.length) return false;
  return post(client, g, 'crypto', s.cryptoChannelId, chunkEmbeds(embeds), { replace: s.stockBoardEdit, now });
}

/** 1分ごとに呼ぶ。出す間隔(分)がたったサーバーのボードを出す */
export async function boardTick(client, now = Date.now()) {
  for (const g of client.guilds.cache.keys()) {
    try {
      const s = getSettings(g); if (!s.stocksEnabled) continue;
      if (s.stockChannelId && boardDue(g, 'stock', s.stockBoardMin, now)) await postBoard(client, g, now);
      if (s.cryptoChannelId && boardDue(g, 'crypto', s.stockBoardMin, now)) await postCryptoBoard(client, g, now);
    } catch (e) { console.error(`[stockboard] 失敗 (${g}):`, e.message); }
  }
}

/** 「一番下に出す」の対象(状態: board:stock)。出し直すのは、一番下になければ、消して出し直す */
export const stockStickItem = (client) => ({ kind: 'stock', prio: 20, state: (g) => (getSettings(g).stockBoardEdit ? getKV(g, 'board:stock', {}) : null), run: (g) => repostStock(client, g) });
/** チャンネルで誰かが話したあとの、出し直し(「一番下に出す」がオンのときだけ) */
export async function repostStock(client, g) { const s = getSettings(g); if (!s.stockBoardEdit) return false; return postBoard(client, g); }

/** 仮想通貨のボード用の「一番下に出す」(状態: board:crypto) */
export const cryptoStickItem = (client) => ({ kind: 'crypto', prio: 21, state: (g) => (getSettings(g).stockBoardEdit && getSettings(g).cryptoChannelId ? getKV(g, 'board:crypto', {}) : null), run: (g) => repostCrypto(client, g) });
export async function repostCrypto(client, g) { const s = getSettings(g); if (!s.stockBoardEdit) return false; return postCryptoBoard(client, g); }
