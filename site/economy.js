// Réglages de l'économie : tout ce qui touche aux deux monnaies est ici.
//  - CasinoCoins (CC) : la monnaie du casino Discord.
//  - Poképièces (PP) : la monnaie des boosters sur le site.
// Conversion possible dans un seul sens : CasinoCoins -> Poképièces.
import crypto from 'node:crypto';

export const START_COINS = 1000;        // CasinoCoins offerts à la création du compte
export const DAILY_COINS = 250;         // daily du casino (/daily sur Discord), en CasinoCoins
export const START_POKE = 400;          // Poképièces offertes à la création du compte (2 boosters)
export const DAILY_POKE = 200;          // daily du site, en Poképièces (1 booster par jour)
export const DAILY_COOLDOWN_MS = 20 * 60 * 60 * 1000; // 20 h, pour ne pas punir ceux qui passent un peu plus tôt

// Conversion : CONVERT_RATE CasinoCoins donnent 1 Poképièce
export const CONVERT_RATE = 20;
export const CONVERT_MIN = 20;          // en CasinoCoins

// Valeur de revente d'un double, par rareté (en Poképièces)
export const SELL_VALUE = { C: 5, U: 10, R: 30, H: 80, X: 250 };

export const TIER_LABEL = { C: 'Commune', U: 'Peu commune', R: 'Rare', H: 'Holo', X: 'Ultra rare' };

// Prix des boosters en Poképièces. Chaque booster = une liste d'emplacements, chaque emplacement = des poids par rareté
export const PACKS = {
  standard: {
    name: 'Booster',
    price: 200,
    slots: [
      { C: 90, U: 10 },
      { C: 90, U: 10 },
      { C: 90, U: 10 },
      { U: 70, R: 30 },
      { R: 70, H: 22, X: 8 },
    ],
  },
  premium: {
    name: 'Booster Premium',
    price: 600,
    slots: [
      { C: 60, U: 40 },
      { C: 60, U: 40 },
      { U: 50, R: 50 },
      { R: 60, H: 40 },
      { H: 60, X: 40 },
    ],
  },
};

// Transforme la rareté française de TCGdex en 5 paliers
export function tierFromRarity(rarity = '') {
  const r = rarity.toLowerCase().trim();
  if (!r || r === 'commune' || r === 'aucune' || r === 'none') return 'C';
  if (r === 'peu commune') return 'U';
  if (r === 'rare') return 'R';
  if (r.includes('holo') || r.includes('double')) return 'H';
  return 'X'; // ultra, illustration, secrète, hyper, chromatique…
}

const ORDER = ['C', 'U', 'R', 'H', 'X'];

function pickWeighted(weights) {
  const entries = Object.entries(weights);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let n = crypto.randomInt(total);
  for (const [tier, w] of entries) {
    if (n < w) return tier;
    n -= w;
  }
  return entries[0][0];
}

// Tire les cartes d'un booster. byTier = { C: [cartes], U: [...], ... }
export function drawPack(byTier, packKey) {
  const pack = PACKS[packKey];
  const drawn = [];
  for (const slot of pack.slots) {
    let tier = pickWeighted(slot);
    // Si l'extension n'a aucune carte de ce palier, on descend puis on monte
    if (!byTier[tier]?.length) {
      const i = ORDER.indexOf(tier);
      const fallback = [...ORDER.slice(0, i).reverse(), ...ORDER.slice(i + 1)].find(t => byTier[t]?.length);
      tier = fallback;
    }
    const pool = byTier[tier];
    drawn.push(pool[crypto.randomInt(pool.length)]);
  }
  return drawn;
}
