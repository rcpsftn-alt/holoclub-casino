// Logique des jeux du casino (sans Discord), pour pouvoir la tester et l'équilibrer.
import crypto from 'node:crypto';

const rand = n => crypto.randomInt(n);

// ---------- Pile ou face ----------
export const COINFLIP_PAYOUT = 1.95; // la maison garde 2,5 %
export function coinflip(choice) {
  const result = rand(2) === 0 ? 'pile' : 'face';
  const win = result === choice;
  return { result, win, multiplier: win ? COINFLIP_PAYOUT : 0 };
}

// ---------- Machine à sous ----------
export const SLOT_SYMBOLS = [
  { s: '🍒', w: 30, three: 5 },
  { s: '🍋', w: 25, three: 8 },
  { s: '🍇', w: 20, three: 12 },
  { s: '🔔', w: 13, three: 25 },
  { s: '⭐', w: 8, three: 60 },
  { s: '💎', w: 3, three: 300 },
  { s: '7️⃣', w: 1, three: 2500 },
];
const SLOT_TOTAL = SLOT_SYMBOLS.reduce((s, x) => s + x.w, 0);
function reel() {
  let n = rand(SLOT_TOTAL);
  for (const x of SLOT_SYMBOLS) { if (n < x.w) return x; n -= x.w; }
}
export function slots() {
  const reels = [reel(), reel(), reel()];
  const [a, b, c] = reels;
  let multiplier = 0, label = 'Perdu';
  if (a === b && b === c) { multiplier = a.three; label = a.s === '7️⃣' ? 'JACKPOT' : `Trois ${a.s}`; }
  else if (a === b || b === c || a === c) { multiplier = 1; label = 'Une paire : mise remboursée'; } // RTP total ≈ 94 %
  return { reels: reels.map(r => r.s), multiplier, label };
}
export const randomSymbol = () => reel().s;

// ---------- Roulette européenne ----------
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export const colorOf = n => (n === 0 ? 'vert' : RED.has(n) ? 'rouge' : 'noir');
export function roulette(bet, number) {
  const n = rand(37);
  const win = {
    rouge: colorOf(n) === 'rouge',
    noir: colorOf(n) === 'noir',
    pair: n !== 0 && n % 2 === 0,
    impair: n % 2 === 1,
    '1-18': n >= 1 && n <= 18,
    '19-36': n >= 19,
    numero: n === number,
  }[bet];
  return { n, color: colorOf(n), win, multiplier: win ? (bet === 'numero' ? 36 : 2) : 0 };
}

// ---------- Blackjack ----------
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
export function newShoe(decks = 4) {
  const cards = [];
  for (let d = 0; d < decks; d++) for (const s of SUITS) for (const r of RANKS) cards.push({ r, s });
  for (let i = cards.length - 1; i > 0; i--) { const j = rand(i + 1); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}
export function handValue(hand) {
  let total = 0, aces = 0;
  for (const { r } of hand) {
    if (r === 'A') { total += 11; aces++; }
    else total += ['J', 'Q', 'K'].includes(r) ? 10 : Number(r);
  }
  while (total > 21 && aces) { total -= 10; aces--; }
  return total;
}
export const isBlackjack = hand => hand.length === 2 && handValue(hand) === 21;
export const showHand = (hand, hideSecond = false) => hand.map((c, i) => (hideSecond && i === 1 ? '🂠' : `\`${c.r}${c.s}\``)).join(' ');

export function startBlackjack() {
  const shoe = newShoe();
  const g = { shoe, player: [shoe.pop(), shoe.pop()], dealer: [shoe.pop(), shoe.pop()], doubled: false, done: false };
  if (isBlackjack(g.player) || isBlackjack(g.dealer)) finishBlackjack(g);
  return g;
}
export function hit(g) {
  g.player.push(g.shoe.pop());
  if (handValue(g.player) >= 21) finishBlackjack(g);
}
export function doubleDown(g) {
  g.doubled = true;
  g.player.push(g.shoe.pop());
  finishBlackjack(g);
}
// Le croupier tire jusqu'à 17 puis on calcule le résultat (multiplicateur sur la mise totale)
export function finishBlackjack(g) {
  g.done = true;
  const p = handValue(g.player);
  const pBJ = isBlackjack(g.player) && !g.doubled;
  const dBJ = isBlackjack(g.dealer);
  if (p <= 21 && !pBJ && !dBJ) while (handValue(g.dealer) < 17) g.dealer.push(g.shoe.pop());
  const d = handValue(g.dealer);
  if (pBJ && dBJ) Object.assign(g, { outcome: 'Égalité', multiplier: 1 });
  else if (pBJ) Object.assign(g, { outcome: 'Blackjack !', multiplier: 2.5 });
  else if (dBJ) Object.assign(g, { outcome: 'Blackjack du croupier', multiplier: 0 });
  else if (p > 21) Object.assign(g, { outcome: 'Tu as sauté', multiplier: 0 });
  else if (d > 21) Object.assign(g, { outcome: 'Le croupier a sauté', multiplier: 2 });
  else if (p > d) Object.assign(g, { outcome: 'Gagné', multiplier: 2 });
  else if (p === d) Object.assign(g, { outcome: 'Égalité', multiplier: 1 });
  else Object.assign(g, { outcome: 'Perdu', multiplier: 0 });
}
