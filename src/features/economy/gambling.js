import { rnd, roundProb } from './games.js';
/**
 * 新しいギャンブル(ルーレット・丁半・ハイ&ロー・競馬)の、確率と配当。
 * どれも「当たる確率 p」から、配当の倍率を m = 還元率 ÷ p と決める(還元率 = 賭け金に対して、平均で戻る割合。サーバーの設定 payoutRate)。
 * なので、どの賭け方を選んでも、長い目で見た戻りは、同じになる(還元率 95% なら、賭け金の95%)。
 */
export const payoutFor = (bet, prob, rate, rng = rnd) => roundProb(bet * (rate / 100) / prob, rng); // 当たったときに、戻る合計(賭け金を含む)
export const multFor = (prob, rate) => rate / 100 / prob;

/* ---------- ルーレット(ヨーロッパ式: 0〜36 の37マス)---------- */
export const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export const roulColor = (n) => (n === 0 ? 'green' : RED.has(n) ? 'red' : 'black');
export const roulEmoji = (n) => ({ green: '🟢', red: '🔴', black: '⚫' })[roulColor(n)];
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
export const ROULETTE_BETS = {
  red: { label: '🔴 赤', win: (n) => roulColor(n) === 'red', count: 18 }, black: { label: '⚫ 黒', win: (n) => roulColor(n) === 'black', count: 18 },
  even: { label: '偶数', win: (n) => n > 0 && n % 2 === 0, count: 18 }, odd: { label: '奇数', win: (n) => n % 2 === 1, count: 18 },
  low: { label: '前半(1〜18)', win: (n) => n >= 1 && n <= 18, count: 18 }, high: { label: '後半(19〜36)', win: (n) => n >= 19, count: 18 },
  d1: { label: '1段目(1〜12)', win: (n) => n >= 1 && n <= 12, count: 12 }, d2: { label: '2段目(13〜24)', win: (n) => n >= 13 && n <= 24, count: 12 }, d3: { label: '3段目(25〜36)', win: (n) => n >= 25, count: 12 },
};
export const spinRoulette = (rng = rnd) => Math.floor(rng() * 37);
/** 賭け方: { kind: 'red'|…|'number', number? } → { label, win(n), prob } */
export function rouletteBet(kind, number = null) {
  if (number !== null && number !== undefined) { const n = Math.floor(number); return { label: `数字 ${n}`, win: (x) => x === n, prob: 1 / 37 }; }
  const b = ROULETTE_BETS[kind] ?? ROULETTE_BETS.red; return { label: b.label, win: b.win, prob: b.count / 37 };
}
export const ROULETTE_NUMBERS = range(0, 36);

/* ---------- 丁半(サイコロ2つ。合計が偶数 = 丁、奇数 = 半)---------- */
export const rollChohan = (rng = rnd) => { const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 6); return { dice: [a, b], sum: a + b, side: (a + b) % 2 === 0 ? 'cho' : 'han' }; };
export const CHOHAN_PROB = 0.5; // 2つの合計は、偶数と奇数が、ちょうど半分ずつ(18通りずつ)

/* ---------- ハイ&ロー(カード 1〜13)---------- */
export const drawCard = (rng = rnd) => 1 + Math.floor(rng() * 13);
export const cardName = (n) => ({ 1: 'A', 11: 'J', 12: 'Q', 13: 'K' })[n] ?? String(n);
/** 場のカード card に対して、dir('high'|'low')を選んだとき: 勝つ確率・引き分け(同じ数字。賭け金が戻る)の確率 */
export const hlProbs = (card, dir) => ({ win: (dir === 'high' ? 13 - card : card - 1) / 13, tie: 1 / 13 });
/** 倍率(引き分けで賭け金が戻る分を、考えて決める)。勝てない選択(確率 0)は、null */
export function hlMult(card, dir, rate) { const { win, tie } = hlProbs(card, dir); if (win <= 0) return null; const m = (rate / 100 - tie) / win; return m < 1 ? null : m; } // 勝っても、賭け金より減る(倍率が1未満になる)選び方は、出さない
/** 場に出すカード: ハイもローも選べない(どちらも、割に合わない)カードは、引き直す */
export function drawPlayableCard(rate, rng = rnd) { for (let k = 0; k < 50; k++) { const c = drawCard(rng); if (hlMult(c, 'high', rate) || hlMult(c, 'low', rate)) return c; } return 7; }
export function hlResolve(card, dir, rate, bet, rng = rnd) {
  const next = drawCard(rng), won = dir === 'high' ? next > card : next < card, tie = next === card;
  const m = hlMult(card, dir, rate);
  return { next, result: tie ? 'tie' : won ? 'win' : 'lose', total: tie ? bet : won ? roundProb(bet * m, rng) : 0 };
}

/* ---------- 競馬(6頭。強い馬ほど、当たりやすいが、配当は低い)---------- */
export const HORSES = [
  { n: 1, name: 'ルミノフォース', emoji: '🐎', prob: 0.34 }, { n: 2, name: 'ハヤテノツバサ', emoji: '🏇', prob: 0.24 }, { n: 3, name: 'ミライノキセキ', emoji: '🐴', prob: 0.17 },
  { n: 4, name: 'ダークホース', emoji: '🦄', prob: 0.12 }, { n: 5, name: 'オオアナノユメ', emoji: '🐎', prob: 0.08 }, { n: 6, name: 'ウルトラレアン', emoji: '🏇', prob: 0.05 },
];
export function runRace(rng = rnd) { const r = rng(); let acc = 0; for (const h of HORSES) { acc += h.prob; if (r < acc) return h.n; } return HORSES.at(-1).n; }
export const horseOf = (n) => HORSES.find((h) => h.n === n) ?? HORSES[0];

/* ---------- コイントス(表か裏か。当たれば、約2倍)---------- */
export const flipCoin = (rng = rnd) => (rng() < 0.5 ? 'heads' : 'tails');
export const COIN_PROB = 0.5;

/* ---------- じゃんけん(ボットと1回勝負。勝ち = 配当、あいこ = 賭け金が戻る、負け = 没収)---------- */
export const HANDS = { rock: { label: 'グー', emoji: '✊' }, scissors: { label: 'チョキ', emoji: '✌️' }, paper: { label: 'パー', emoji: '🖐️' } };
const BEATS = { rock: 'scissors', scissors: 'paper', paper: 'rock' };
export const jankenResult = (me, bot) => (me === bot ? 'tie' : BEATS[me] === bot ? 'win' : 'lose');
export const jankenBot = (rng = rnd) => ['rock', 'scissors', 'paper'][Math.floor(rng() * 3)];
/** 勝ったときに、戻る倍率(あいこで賭け金が戻るので、そのぶんを引いて決める。還元率が低くても、1倍を下回らない) */
export const jankenMult = (rate) => Math.max(1, (rate / 100 - 1 / 3) / (1 / 3));

/* ---------- バカラ(プレイヤー / バンカー / タイ)---------- */
// カードの点: A=1, 2〜9=そのまま, 10・J・Q・K=0。合計の1の位で勝負(9が最強)。ここでは、山が十分に多い(引いても、確率が変わらない)ものとして、正確に数える
const BACC_VAL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 0, 0, 0]; // 添字 = カードの数字(1〜13)
const bankerDraws = (b, pThird) => { // pThird: プレイヤーが3枚目に引いた点(引かなかったときは null)
  if (b >= 7) return false; if (pThird === null) return b <= 5;
  if (b <= 2) return true; if (b === 3) return pThird !== 8; if (b === 4) return pThird >= 2 && pThird <= 7; if (b === 5) return pThird >= 4 && pThird <= 7; return pThird === 6 || pThird === 7; // b === 6
};
export function baccaratPlay(rng = rnd) {
  const draw = () => 1 + Math.floor(rng() * 13), val = (c) => BACC_VAL[c];
  const P = [draw(), draw()], B = [draw(), draw()], tot = (h) => h.reduce((a, c) => a + val(c), 0) % 10;
  let pt = tot(P), bt = tot(B), pThird = null;
  if (pt < 8 && bt < 8) { // ナチュラル(8か9)のときは、どちらも引かない
    if (pt <= 5) { const c = draw(); P.push(c); pThird = val(c); pt = tot(P); }
    if (bankerDraws(bt, pThird)) { B.push(draw()); bt = tot(B); }
  }
  return { player: P, banker: B, pt, bt, result: pt > bt ? 'player' : bt > pt ? 'banker' : 'tie' };
}
function baccaratProbs() { // 全部の場合を数えて、確率を出す(1回だけ)
  const out = { player: 0, banker: 0, tie: 0 }, w = (c) => (c === 0 ? 4 : 1) / 13; // 点が 0 になるカードは4種類(10・J・Q・K)
  const pts = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (const a of pts) for (const b of pts) for (const c of pts) for (const d of pts) {
    let p = w(a) * w(b) * w(c) * w(d), pt = (a + b) % 10, bt = (c + d) % 10;
    const rec = (prob, ptt, btt) => { out[ptt > btt ? 'player' : btt > ptt ? 'banker' : 'tie'] += prob; };
    if (pt >= 8 || bt >= 8) { rec(p, pt, bt); continue; }
    if (pt <= 5) {
      for (const x of pts) { const px = p * w(x), pt2 = (pt + x) % 10; if (bankerDraws(bt, x)) { for (const y of pts) rec(px * w(y), pt2, (bt + y) % 10); } else rec(px, pt2, bt); }
    } else if (bankerDraws(bt, null)) { for (const y of pts) rec(p * w(y), pt, (bt + y) % 10); } else rec(p, pt, bt);
  }
  return out;
}
export const BACC_PROB = baccaratProbs();
/** 賭け先ごとの、当たる確率と、引き分け(タイのとき、プレイヤー・バンカーは賭け金が戻る)の確率、倍率 */
export const baccaratOdds = (on, rate) => {
  if (on === 'tie') return { win: BACC_PROB.tie, tie: 0, mult: rate / 100 / BACC_PROB.tie };
  const win = BACC_PROB[on]; return { win, tie: BACC_PROB.tie, mult: Math.max(1, (rate / 100 - BACC_PROB.tie) / win) };
};

/* ---------- シックボー(サイコロ3つ)---------- */
export const rollSicbo = (rng = rnd) => [1, 2, 3].map(() => 1 + Math.floor(rng() * 6));
export const sicboIsTriple = (d) => d[0] === d[1] && d[1] === d[2];
export const SICBO_BETS = { big: '大(合計 11〜17)', small: '小(合計 4〜10)', triple: 'ぞろ目(3つとも同じ)' };
const sicboWin = (on, d, num) => { const sum = d[0] + d[1] + d[2], tr = sicboIsTriple(d); return on === 'big' ? sum >= 11 && !tr : on === 'small' ? sum <= 10 && !tr : on === 'triple' ? tr : d.includes(num); }; // 大小は、ぞろ目のとき、負け(カジノと同じ)
export const sicboWins = sicboWin;
export const sicboProb = (on, num = 1) => { let n = 0; for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) if (sicboWin(on, [a, b, c], num)) n++; return n / 216; };

/* ---------- ビデオポーカー(ジャックス・オア・ベター)---------- */
// カード: 0〜51(数字 = c % 13 + 1、マーク = floor(c / 13))
export const POKER_PAYS = [['royal', 'ロイヤルストレートフラッシュ', 800], ['sf', 'ストレートフラッシュ', 50], ['quads', 'フォーカード', 25], ['fh', 'フルハウス', 9], ['flush', 'フラッシュ', 6], ['straight', 'ストレート', 4], ['trips', 'スリーカード', 3], ['two', 'ツーペア', 2], ['jacks', 'ジャックス・オア・ベター(Jのペア以上)', 1]];
export const pokerRankName = (c) => ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'][(c % 13) + 1];
export const pokerSuit = (c) => ['♠', '♥', '♦', '♣'][Math.floor(c / 13)];
export const pokerCardText = (c) => `${pokerSuit(c)}${pokerRankName(c)}`;
export function pokerEval(cards) {
  const r = cards.map((c) => (c % 13) + 1), s = cards.map((c) => Math.floor(c / 13)), cnt = {}; for (const x of r) cnt[x] = (cnt[x] ?? 0) + 1;
  const groups = Object.entries(cnt).map(([k, v]) => [Number(k), v]).sort((a, b) => b[1] - a[1] || b[0] - a[0]), flush = s.every((x) => x === s[0]);
  const sorted = [...r].sort((a, b) => a - b), uniq = new Set(r).size === 5;
  const straight = uniq && (sorted[4] - sorted[0] === 4 || (sorted.join() === '1,10,11,12,13')), royal = straight && flush && sorted.join() === '1,10,11,12,13';
  if (royal) return 'royal'; if (straight && flush) return 'sf'; if (groups[0][1] === 4) return 'quads'; if (groups[0][1] === 3 && groups[1][1] === 2) return 'fh';
  if (flush) return 'flush'; if (straight) return 'straight'; if (groups[0][1] === 3) return 'trips'; if (groups[0][1] === 2 && groups[1][1] === 2) return 'two';
  if (groups[0][1] === 2 && (groups[0][0] >= 11 || groups[0][0] === 1)) return 'jacks'; return null;
}
export const pokerPay = (kind) => POKER_PAYS.find((x) => x[0] === kind)?.[2] ?? 0;
export function pokerDeal(rng = rnd) { const deck = Array.from({ length: 52 }, (_, k) => k); for (let k = 51; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [deck[k], deck[j]] = [deck[j], deck[k]]; } return deck.slice(0, 5); }
/** 交換: 残すカード(mask のビット)以外を、山(配られていない47枚)から引き直す */
export function pokerDraw(cards, mask, rng = rnd) {
  const rest = Array.from({ length: 52 }, (_, k) => k).filter((k) => !cards.includes(k)); for (let k = rest.length - 1; k > 0; k--) { const j = Math.floor(rng() * (k + 1)); [rest[k], rest[j]] = [rest[j], rest[k]]; }
  let n = 0; return cards.map((c, k) => (mask & (1 << k) ? c : rest[n++]));
}
