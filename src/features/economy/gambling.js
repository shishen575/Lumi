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
