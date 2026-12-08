// Réglages de l'économie : tout ce qui touche aux deux monnaies et aux boosters est ici.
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
export const CONVERT_DAY_MAX = 5_000_000; // CasinoCoins convertis au plus par joueur sur 24 h glissantes

// Boosters gratuits : 1 toutes les 10 minutes, on peut en stocker 20 au maximum
export const FREE_PACK_EVERY_MS = 10 * 60 * 1000;
export const FREE_PACK_MAX = 20;
export const FREE_PACK_START = 1; // offert à la création du compte (et aux comptes existants)

// Prix d'un booster en Poképièces (les petits boosters spéciaux de 4-5 cartes coûtent moins cher)
export const PACK_PRICE = 200;
export const SMALL_PACK_PRICE = 120;

// ---------------------------------------------------------------------------
// Classes de rareté. Chaque carte reçoit une classe à partir de sa rareté TCGdex.
//   C  Commune · U  Peu commune · R  Rare · RH Rare holo
//   H1 Double rare, V, VMAX, VSTAR, LV.X, Prime, Radieux, Magnifique, HIGH-TECH…
//   UR Ultra rare / Full Art · IR Illustration rare · SH Chromatique (shiny)
//   SIR Illustration spéciale rare · HR Hyper rare / secrète / gold
//   PIKA Pikachu Rare (série 30 ans) · RGB RGB Rare (les 3 Mew de la série 30 ans)
// ---------------------------------------------------------------------------
export const CLASS_LABEL = {
  C: 'Commune', U: 'Peu commune', R: 'Rare', RH: 'Rare holo', H1: 'Double rare / V', UR: 'Ultra rare',
  IR: 'Illustration rare', SH: 'Chromatique', SIR: 'Illustration spéciale rare', HR: 'Hyper rare', PIKA: 'Pikachu Rare',
  RGB: 'RGB Rare',
};
// Palier d'affichage (couleur, brillance, annonces) : C, U, R, H (holo), X (gros hit)
export const CLASS_TIER = { C: 'C', U: 'U', R: 'R', RH: 'H', H1: 'H', PIKA: 'H', UR: 'X', IR: 'X', SH: 'X', SIR: 'X', HR: 'X', RGB: 'X' };
export const TIER_LABEL = { C: 'Commune', U: 'Peu commune', R: 'Rare', H: 'Holo', X: 'Ultra rare' };
// Valeur de revente d'un double (en Poképièces)
export const SELL_VALUE = { C: 5, U: 10, R: 25, RH: 40, H1: 60, PIKA: 60, UR: 120, IR: 120, SH: 120, SIR: 300, HR: 400, RGB: 2000 };

const RARITY_CLASS = {
  'commune': 'C', 'peu commune': 'U', 'rare': 'R',
  'holo rare': 'RH', 'rare holo': 'RH',
  'double rare': 'H1', 'holo rare v': 'H1', 'holo rare vmax': 'H1', 'holo rare vstar': 'H1', 'rare holo lv.x': 'H1',
  'rare prime': 'H1', 'légende': 'H1', 'radieux rare': 'H1', 'magnifique': 'H1', 'high-tech rare': 'H1',
  'mega attack rare': 'H1', 'futuristic rare': 'H1', 'rgb rare': 'RGB',
  'ultra rare': 'UR', 'dresseur full art': 'UR', 'chromatique ultra rare': 'UR',
  'illustration rare': 'IR',
  'shiny rare': 'SH', 'shiny rare v': 'SH', 'shiny rare vmax': 'SH',
  'illustration spéciale rare': 'SIR',
  'hyper rare': 'HR', 'méga hyper rare': 'HR', 'magnifique rare': 'HR', 'rare noir blanc': 'HR',
  'pikachu rare': 'PIKA',
  // Pokémon TCG Pocket : ◆ à ◆◆◆◆, ★ à ★★★, ✦ / ✦✦ (chromatiques) et 👑 (couronne, la plus rare)
  'un diamant': 'C', 'deux diamants': 'U', 'trois diamants': 'R', 'quatre diamants': 'UR',
  'une étoile': 'IR', 'deux étoiles': 'SIR', 'trois étoiles': 'HR',
  'un chromatique': 'SH', 'deux chromatiques': 'SH', 'couronne': 'RGB',
};
// Noms affichés pour les extensions Pocket (taux, récap) à la place des noms du jeu de cartes
export const POCKET_LABEL = {
  C: '◆', U: '◆◆', R: '◆◆◆', UR: '◆◆◆◆', IR: '★', SIR: '★★', HR: '★★★', SH: '✦ Chromatique', RGB: '👑 Couronne',
};
export const classLabel = (cls, serie) => (serie === 'tcgp' && POCKET_LABEL[cls]) || CLASS_LABEL[cls];
export function classFromRarity(rarity = '') {
  return RARITY_CLASS[rarity.toLowerCase().trim()] || 'C';
}

// ---------------------------------------------------------------------------
// Structure des boosters, par époque. Un booster = une liste d'emplacements,
// dans l'ordre d'ouverture : communes, peu communes, reverse, puis le hit en dernier.
// Chaque emplacement = des poids par classe (une classe absente de l'extension est ignorée).
// Taux inspirés des taux constatés par les joueurs pour chaque époque.
// ---------------------------------------------------------------------------
const C = { C: 1 }, U = { U: 1 }, R = { R: 1 };
const times = (n, slot) => Array.from({ length: n }, () => slot);
const REVERSE = { C: 55, U: 33, R: 10, RH: 2, SH: 0 };

const ERAS = {
  // Wizards (Set de base, Jungle, Neo…) : 11 cartes, une rare sur trois est holo
  // (Neo Revelation, Neo Destiny : un Pokémon Brillant peut remplacer la rare, environ 1 booster sur 50)
  wotc: { label: '11 cartes · 1 rare', slots: [...times(7, C), ...times(3, U), { R: 67, RH: 33, UR: 2 }] },
  // e-Card : 9 cartes avec une reverse
  ecard: { label: '9 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(2, U), REVERSE, { R: 67, RH: 33 }] },
  // POP : petits boosters de 4 cartes
  pop: { label: '4 cartes · 1 rare', price: SMALL_PACK_PRICE, slots: [C, C, U, { R: 70, RH: 30 }] },
  // EX (2003-2007) : 9 cartes
  ex: { label: '9 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(2, U), REVERSE, { R: 62, RH: 28, H1: 8, UR: 1.5, HR: 0.5 }] },
  // Diamant & Perle, Platine, HeartGold SoulSilver, L'appel des Légendes : 10 cartes
  dp: { label: '10 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(3, U), REVERSE, { R: 62, RH: 26, H1: 10, UR: 1.5, HR: 0.5 }] },
  // Noir & Blanc, XY : 10 cartes
  bw: { label: '10 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(3, U), REVERSE, { R: 60, RH: 26, H1: 10, UR: 3, HR: 1 }] },
  // Soleil & Lune : 10 cartes
  sm: { label: '10 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(3, U), REVERSE, { R: 58, RH: 24, H1: 12, UR: 4.5, HR: 1.5 }] },
  // Épée & Bouclier : 10 cartes
  swsh: { label: '10 cartes · 1 reverse · 1 rare', slots: [...times(5, C), ...times(3, U), REVERSE, { R: 52, RH: 24, H1: 17, UR: 5, HR: 2 }] },
  // Écarlate & Violet, Méga-Évolution : 10 cartes, 2 reverses (la 2e peut être une illustration rare)
  sv: {
    label: '10 cartes · 2 reverses · 1 rare',
    slots: [...times(4, C), ...times(3, U), REVERSE,
      { C: 50.5, U: 30, R: 9.8, IR: 7.7, SIR: 2 },
      { R: 72, H1: 20, UR: 6.8, HR: 1.2 }],
  },
};

// Pokémon TCG Pocket : 5 cartes, 3 ◆ puis 2 cartes tirées avec les taux affichés dans le jeu
// (4e carte et 5e carte ; ✦ et ✦✦ réunis en SH ; une extension sans chromatique répartit leur part sur les autres).
// fixed: {} : ici, tous les taux sont donnés tels quels (pas de taux fixe 1/400 pour les hyper rares).
ERAS.tcgp = {
  label: '5 cartes · 2 cartes ◆◆ ou mieux', price: SMALL_PACK_PRICE, fixed: {},
  slots: [C, C, C,
    { U: 89, R: 4.95, UR: 1.666, IR: 2.572, SIR: 0.5, HR: 0.222, SH: 1.047, RGB: 0.04 },
    { U: 56, R: 19.8, UR: 6.664, IR: 10.288, SIR: 2, HR: 0.888, SH: 4.19, RGB: 0.16 }],
};

const SERIE_ERA = {
  tcgp: 'tcgp',
  base: 'wotc', neo: 'wotc', misc: 'wotc', ecard: 'ecard', pop: 'pop', ex: 'ex',
  dp: 'dp', pl: 'dp', hgss: 'dp', col: 'dp', bw: 'bw', xy: 'bw', sm: 'sm', swsh: 'swsh', sv: 'sv', me: 'sv',
};

// Extensions spéciales dont le booster ne suit pas la règle de leur époque
const SPECIAL = {
  // 30 ans : 5 cartes et un Pikachu garanti
  '30th': {
    label: '5 cartes · 1 rare · 1 Pikachu garanti', price: SMALL_PACK_PRICE,
    slots: [C, C, C, { R: 55, H1: 25, IR: 13, SIR: 5, HR: 2, RGB: 1 }, { PIKA: 1 }],
  },
  // Célébrations (25 ans) : 4 cartes, la dernière est holo ou mieux
  cel25: { label: '4 cartes · 1 holo garantie', price: SMALL_PACK_PRICE, slots: [R, R, R, { RH: 55, H1: 35, UR: 7, HR: 3 }] },
};

// Booster Mystère : chaque carte vient d'une extension au hasard (toutes époques confondues),
// structure d'un booster moderne, même prix qu'un booster normal. Ni Pikachu 30 ans ni Mew RGB (propres à la série 30 ans).
export const MYSTERY = {
  id: 'mystery', name: 'Booster Mystère', exclude: ['PIKA', 'RGB'],
  label: '10 cartes de toutes les extensions · 1 rare',
  slots: [...times(4, C), ...times(3, U), REVERSE,
    { C: 50.5, U: 30, R: 9.8, IR: 7.7, SIR: 2 },
    { R: 52, RH: 22, H1: 17, UR: 6, SH: 1, HR: 2 }],
};

// Vrais taux de la vraie vie, par extension (Écarlate et Violet, Méga-Évolution, 30 ans) : « 1 booster sur N »
// pour chaque rareté. Source : TCGplayer Authentication Center (des milliers de boosters ouverts par extension),
// relevé sur pullrates.com le 03/12/2026. Classes : H1 = double rare (+ HIGH-TECH / ACE SPEC, + Méga attaque,
// + Futuristic au 30 ans), UR = ultra rare (+ chromatique ultra rare), IR, SIR, SH = chromatique, HR = hyper rare,
// méga hyper rare ou rare noir blanc.
// Rare noir blanc (Foudre Noire, Flamme Blanche) : aucune tirée sur 700 boosters, taux réel inconnu ; estimé à
// 1 sur 1 000, entre l'estimation de pullrates (1 sur 500) et celle des méga hyper rares (1 sur 1 260 à 1 786).
const per = (...n) => n.reduce((s, x) => s + 1 / x, 0); // plusieurs raretés réunies dans une classe
export const SET_RATES = {
  'sv01': { H1: 1 / 7, UR: 1 / 15, IR: 1 / 13, SIR: 1 / 32, HR: 1 / 54 },
  'sv02': { H1: 1 / 7, UR: 1 / 15, IR: 1 / 13, SIR: 1 / 32, HR: 1 / 57 },
  'sv03': { H1: 1 / 7, UR: 1 / 15, IR: 1 / 13, SIR: 1 / 32, HR: 1 / 52 },
  'sv03.5': { H1: 1 / 8, UR: 1 / 16, IR: 1 / 12, SIR: 1 / 32, HR: 1 / 51 },
  'sv04': { H1: 1 / 6, UR: 1 / 15, IR: 1 / 13, SIR: 1 / 47, HR: 1 / 82 },
  'sv04.5': { H1: 1 / 6, UR: per(15, 13), IR: 1 / 14, SIR: 1 / 58, HR: 1 / 62, SH: 1 / 4 },
  'sv05': { H1: per(6, 20), UR: 1 / 15, IR: 1 / 13, SIR: 1 / 86, HR: 1 / 139 },
  'sv06': { H1: per(6, 20), UR: 1 / 15, IR: 1 / 13, SIR: 1 / 86, HR: 1 / 146 },
  'sv06.5': { H1: per(6, 20), UR: 1 / 15, IR: 1 / 12, SIR: 1 / 67, HR: 1 / 118 },
  'sv07': { H1: per(6, 20), UR: 1 / 15, IR: 1 / 13, SIR: 1 / 90, HR: 1 / 137 },
  'sv08': { H1: per(6, 20), UR: 1 / 15, IR: 1 / 13, SIR: 1 / 87, HR: 1 / 188 },
  'sv08.5': { H1: per(6, 21), UR: 1 / 13, SIR: 1 / 45, HR: 1 / 180 },
  'sv09': { H1: 1 / 5, UR: 1 / 15, IR: 1 / 12, SIR: 1 / 86, HR: 1 / 137 },
  'sv10': { H1: 1 / 5, UR: 1 / 16, IR: 1 / 12, SIR: 1 / 94, HR: 1 / 149 },
  'sv10.5b': { H1: 1 / 5, UR: 1 / 17, IR: 1 / 6, SIR: 1 / 80, HR: 1 / 1000 },
  'sv10.5w': { H1: 1 / 5, UR: 1 / 17, IR: 1 / 6, SIR: 1 / 80, HR: 1 / 1000 },
  'me01': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 101, HR: 1 / 1260 },
  'me02': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 80, HR: 1 / 1260 },
  'me02.5': { H1: per(5, 29), UR: 1 / 21, IR: 1 / 9, SIR: 1 / 70, HR: 1 / 540 },
  'me03': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 81, HR: 1 / 1786 },
  'me04': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 83, HR: 1 / 956 },
  'me05': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 80, HR: 1 / 1081 },
  'me06': { H1: 1 / 5, UR: 1 / 12, IR: 1 / 9, SIR: 1 / 84, HR: 1 / 1250 },
  '30th': { H1: per(5, 120), IR: 1 / 5, SIR: 1 / 21, RGB: 1 / 4000 },
};

// Sous-extensions sans booster à elles, mélangées dans le booster de leur extension mère
export const SUBSETS = { sma: 'sm115' };

export function packFor(set) {
  if (set.id === MYSTERY.id) return { label: MYSTERY.label, price: PACK_PRICE, size: MYSTERY.slots.length, slots: MYSTERY.slots, fixed: FIXED_CHANCE };
  const def = SPECIAL[set.id] || ERAS[SERIE_ERA[set.serie] || 'sv'];
  const hasShiny = set.cards.some(c => c.cls === 'SH');
  // Destinées Occultes, Destinées de Paldea… : un chromatique peut remplacer la reverse
  const slots = def.slots.map(s => (s === REVERSE && hasShiny ? { ...REVERSE, SH: 22 } : s));
  // fixed : taux fixes par classe (vrais taux de l'extension s'ils sont connus, sinon hyper rare 1/400, Mew RGB 1/4 000)
  return { label: def.label, price: def.price || PACK_PRICE, size: slots.length, slots, fixed: def.fixed ?? { ...FIXED_CHANCE, ...SET_RATES[set.id] } };
}

// ---------------------------------------------------------------------------
// Tirage et calcul des chances (même logique pour les deux, pour que les taux affichés soient exacts)
// ---------------------------------------------------------------------------
const FALLBACK = ['C', 'U', 'R', 'RH', 'H1', 'PIKA', 'UR', 'IR', 'SH', 'SIR', 'HR', 'RGB'];

// Taux fixes, quelle que soit l'époque : une gold / hyper rare / secrète sort 1 booster sur 400,
// un Mew RGB (série 30 ans) 1 booster sur 4 000.
// (Dans les emplacements, le poids de ces classes indique seulement où elles peuvent sortir.)
export const FIXED_CHANCE = { HR: 1 / 400, RGB: 1 / 4000 };

// Probabilités réelles d'un emplacement pour une extension donnée : { classe: probabilité }
export function slotOdds(slot, pools, fixedChance = FIXED_CHANCE) {
  const avail = Object.entries(slot).filter(([k, w]) => w > 0 && pools[k]?.length);
  if (!avail.length) {
    const k = FALLBACK.find(c => pools[c]?.length);
    return { [k]: 1 };
  }
  const fixed = avail.filter(([k]) => fixedChance[k] !== undefined);
  const free = avail.filter(([k]) => fixedChance[k] === undefined);
  const fixedTotal = fixed.reduce((s, [k]) => s + fixedChance[k], 0);
  const rest = free.length ? 1 - fixedTotal : 0;
  const total = free.reduce((s, [, w]) => s + w, 0);
  return Object.fromEntries([
    ...free.map(([k, w]) => [k, (w / total) * rest]),
    ...fixed.map(([k]) => [k, fixedChance[k] / (free.length ? 1 : fixedTotal)]),
  ]);
}

function pick(odds) {
  let n = crypto.randomInt(1_000_000) / 1_000_000;
  for (const [k, p] of Object.entries(odds)) {
    if (n < p) return k;
    n -= p;
  }
  return Object.keys(odds).at(-1);
}

// Une même carte holo ou mieux ne sort pas deux fois dans une ouverture (x10 compris) : seen = cartes holo ou mieux
// déjà sorties. La rareté est tirée avant la carte, donc les taux par rareté ne changent pas ; on écarte seulement
// les cartes déjà sorties de la pioche de cette rareté (s'il n'en reste aucune autre, une répétition reste possible).
export const NO_REPEAT_TIERS = new Set(['H', 'X']);
export function pickCard(pool, seen) {
  let from = pool;
  if (seen && NO_REPEAT_TIERS.has(CLASS_TIER[pool[0]?.cls])) {
    const left = pool.filter(c => !seen.has(c.id));
    if (left.length) from = left;
  }
  const c = from[crypto.randomInt(from.length)];
  if (seen && NO_REPEAT_TIERS.has(CLASS_TIER[c.cls])) seen.add(c.id);
  return c;
}

// Tire un booster. pools = { classe: [cartes] }. Les cartes sortent dans l'ordre des emplacements (hit à la fin).
export function drawPack(pack, pools, seen = null) {
  return pack.slots.map(slot => pickCard(pools[pick(slotOdds(slot, pools, pack.fixed))], seen));
}

// Chances d'une extension : par classe (au moins une par booster) et par carte précise
export function packStats(pack, pools) {
  const perSlot = pack.slots.map(s => slotOdds(s, pools, pack.fixed));
  const classChance = {};
  const cardChance = {};
  for (const k of Object.keys(pools)) {
    const n = pools[k].length;
    if (!n) continue;
    let noClass = 1, noCard = 1;
    for (const o of perSlot) {
      const p = o[k] || 0;
      noClass *= 1 - p;
      noCard *= 1 - p / n;
    }
    classChance[k] = 1 - noClass;
    cardChance[k] = 1 - noCard;
  }
  return { classChance, cardChance };
}
