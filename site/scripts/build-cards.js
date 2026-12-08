// Télécharge toutes les extensions Pokémon (en français) depuis l'API gratuite TCGdex.
// Usage :
//   node scripts/build-cards.js              -> toutes les extensions qui ont des boosters
//   node scripts/build-cards.js sv08 sv09    -> extensions précises (ids TCGdex)
//   node scripts/build-cards.js A1 A2 --merge -> ajoute / met à jour ces extensions dans data/cards.json sans toucher aux autres
//
// - Rareté exacte de chaque carte (via /rarities, quelques requêtes au lieu d'une par carte).
// - Si une carte n'a pas d'image en français, on prend l'image anglaise de la même carte.
// - On ignore les promos, kits du dresseur, McDonald's et les extensions sans images.
// - Les cartes Énergie (catégorie « Énergie » de TCGdex, de base et spéciales) sont retirées du jeu.
// - Pokémon TCG Pocket (série « tcgp ») : boosters de 5 cartes, voir ERAS.tcgp dans economy.js.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classFromRarity, CLASS_TIER, SUBSETS } from '../economy.js';
import { fixOldRares } from './rares-anciennes.js';

const API = 'https://api.tcgdex.net/v2';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cards.json');
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SKIP_SERIES = new Set(['mc', 'tk']);
const SERIE_NAMES = { tcgp: 'TCG Pocket' }; // nom plus court dans la boutique
const MIN_CARDS = 15; // en dessous (avec image), pas de booster crédible

async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await new Promise(r => setTimeout(r, 1000 * i));
    }
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// 1. Rareté de chaque carte
process.stdout.write('Raretés… ');
const rarities = await get(`${API}/fr/rarities`);
const rarityOf = new Map();
await mapLimit(rarities, 6, async name => {
  const d = await get(`${API}/fr/rarities/${encodeURIComponent(name)}`);
  for (const c of d?.cards || []) rarityOf.set(c.id, name);
});
console.log(`${rarityOf.size} cartes`);

// Cartes Énergie (de base et spéciales) : retirées du jeu, elles ne sortent jamais des boosters
const ENERGY = new Set((await get(`${API}/fr/cards?category=${encodeURIComponent('Énergie')}`) || []).map(c => c.id));
console.log(`${ENERGY.size} cartes Énergie écartées`);

// 2. Extensions
const wanted = process.argv.slice(2).filter(a => !a.startsWith('--'));
const all = await get(`${API}/fr/sets`);
const ids = wanted.length ? wanted : all.map(s => s.id);
const parents = new Set(Object.values(SUBSETS));
const toFetch = [...new Set([...ids, ...ids.filter(id => parents.has(id)).flatMap(p => Object.keys(SUBSETS).filter(k => SUBSETS[k] === p))])];

const raw = new Map();
let done = 0;
await mapLimit(toFetch, 8, async id => {
  const [fr, en] = await Promise.all([get(`${API}/fr/sets/${id}`), get(`${API}/en/sets/${id}`)]);
  raw.set(id, { fr, en });
  if (++done % 20 === 0) process.stdout.write(`${done}/${toFetch.length} `);
});
console.log('');

// Extension pas encore traduite chez TCGdex (liste française vide, ex. les dernières de TCG Pocket) :
// on prend les cartes anglaises, avec la rareté traduite et le nom français du Pokémon quand on le connaît
// (même nom anglais sur une autre carte qui existe dans les deux langues).
const needEn = [...raw.values()].some(({ fr, en }) => fr && !fr.cards?.length && en?.cards?.length);
const RARITY_FR = {
  'one diamond': 'Un Diamant', 'two diamond': 'Deux Diamants', 'three diamond': 'Trois Diamants', 'four diamond': 'Quatre Diamants',
  'one star': 'Une Étoile', 'two star': 'Deux Étoiles', 'three star': 'Trois Étoiles', 'one shiny': 'Un Chromatique',
  'two shiny': 'Deux Chromatiques', 'crown': 'Couronne', 'common': 'Commune', 'uncommon': 'Peu Commune', 'rare': 'Rare',
  'double rare': 'Double rare', 'ultra rare': 'Ultra Rare', 'illustration rare': 'Illustration rare',
  'special illustration rare': 'Illustration spéciale rare', 'hyper rare': 'Hyper rare', 'mega hyper rare': 'Méga Hyper Rare',
};
const rarityEnOf = new Map(), nameFr = new Map();
if (needEn) {
  process.stdout.write('Extensions pas encore traduites : raretés et noms anglais… ');
  await mapLimit(await get(`${API}/en/rarities`), 6, async name => {
    const d = await get(`${API}/en/rarities/${encodeURIComponent(name)}`);
    for (const c of d?.cards || []) rarityEnOf.set(c.id, RARITY_FR[name.toLowerCase()] || name);
  });
  const [enAll, frAll] = await Promise.all([get(`${API}/en/cards`), get(`${API}/fr/cards`)]);
  const frById = new Map(frAll.map(c => [c.id, c.name]));
  for (const c of enAll) if (frById.has(c.id) && !nameFr.has(c.name)) nameFr.set(c.name, frById.get(c.id));
  console.log(`${nameFr.size} noms traduits`);
}

// Nom français d'une carte anglaise : nom connu, sinon on traduit la base (« Mega Blastoise ex » -> « Méga-Tortank-ex »)
const REGION = { Alolan: 'd’Alola', Galarian: 'de Galar', Hisuian: 'de Hisui', Paldean: 'de Paldea' };
function nameToFr(n) {
  if (nameFr.has(n)) return nameFr.get(n);
  let m;
  if ((m = n.match(/^(.+) ex$/))) { return `${nameToFr(m[1]) || m[1]}-ex`; }
  if ((m = n.match(/^Mega (.+)$/))) { const b = nameToFr(m[1]); return b && `Méga-${b}`; }
  if ((m = n.match(/^(Alolan|Galarian|Hisuian|Paldean) (.+)$/))) { const b = nameToFr(m[2]); return b && `${b} ${REGION[m[1]]}`; }
  return null;
}

function buildSet(id) {
  const { fr, en } = raw.get(id) || {};
  if (!fr) return null;
  const enImage = new Map((en?.cards || []).filter(c => c.image).map(c => [c.localId, c.image]));
  const cards = [];
  const fromEn = !fr.cards?.length && en?.cards?.length;
  for (const c of fromEn ? en.cards : fr.cards) {
    if (ENERGY.has(c.id)) continue; // pas d'énergies dans HoloClub
    // Aucune image chez TCGdex : illustration fournie à la main (public/cards/<extension>/<numéro>/high.webp)
    const local = fs.existsSync(path.join(PUBLIC, 'cards', fr.id, c.localId, 'high.webp')) ? `/cards/${fr.id}/${c.localId}` : null;
    const image = (fromEn ? c.image : c.image || enImage.get(c.localId)) || local;
    if (!image) continue;
    const rarity = (fromEn ? rarityEnOf.get(c.id) : rarityOf.get(c.id)) || 'Commune';
    const cls = classFromRarity(rarity);
    const name = fromEn ? nameToFr(c.name) || c.name : c.name;
    cards.push({ id: c.id, name, number: c.localId, image, rarity, cls, tier: CLASS_TIER[cls], ...(fromEn || !c.image ? { lang: 'en' } : {}) });
  }
  // Logos possibles, vérifiés plus bas (certains n'existent qu'en .png ou qu'en anglais)
  const logos = [fr.logo, en?.logo].filter(Boolean).flatMap(l => [`${l}.webp`, `${l}.png`]);
  return {
    id: fr.id, name: fr.name, serie: fr.serie?.id || '', serieName: SERIE_NAMES[fr.serie?.id] || fr.serie?.name || '',
    releaseDate: fr.releaseDate || '', logo: null, logos, cards,
  };
}

const sets = [];
for (const id of ids) {
  if (SUBSETS[id]) continue; // ajoutée à son extension mère
  const brief = all.find(s => s.id === id);
  const s = buildSet(id);
  if (!s) continue;
  if (!wanted.length) {
    if (SKIP_SERIES.has(s.serie) || /promo|énergie|energie|carte alternative/i.test(`${s.name} ${brief?.name || ''}`)) continue;
  }
  for (const [sub, parent] of Object.entries(SUBSETS)) {
    if (parent === id) {
      const extra = buildSet(sub);
      if (extra) s.cards.push(...extra.cards);
    }
  }
  if (s.cards.length < MIN_CARDS) {
    if (wanted.length) console.log(`${s.name} : ${s.cards.length} cartes avec image, ignorée`);
    continue;
  }
  sets.push(s);
}

// Vieilles extensions : TCGdex ne distingue pas les rares holo, on les retrouve (voir rares-anciennes.js)
process.stdout.write('Rares holo des vieilles extensions… ');
const old = await fixOldRares(sets, get, mapLimit);
console.log(`${old.checked} rares vérifiées`);

// 3. Vérifie que chaque image existe vraiment (l'API annonce parfois des images absentes du CDN).
//    Image française absente -> image anglaise ; aucune image -> carte retirée des boosters (noImage).
async function exists(url) {
  for (let i = 0; i < 3; i++) {
    try { return (await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15_000) })).status === 200; }
    catch { await new Promise(r => setTimeout(r, 500)); }
  }
  return false;
}
process.stdout.write('Vérification des images… ');
const checks = [];
for (const s of sets) {
  checks.push(async () => {
    // Logo fourni à la main (public/logos/<extension>.png, ex. logos français de Poképédia) : prioritaire
    if (fs.existsSync(path.join(PUBLIC, 'logos', `${s.id}.png`))) s.logo = `/logos/${s.id}.png`;
    else for (const l of s.logos) if (await exists(l)) { s.logo = l; break; }
    delete s.logos;
  });
  for (const c of s.cards) {
    checks.push(async () => {
      // Illustration fournie à la main (public/cards/<extension>/<numéro>/high.webp) : prioritaire
      const local = path.join(PUBLIC, 'cards', s.id, c.number, 'high.webp');
      if (fs.existsSync(local)) { c.image = `/cards/${s.id}/${c.number}`; delete c.lang; return; }
      if (await exists(`${c.image}/low.webp`)) return;
      const enImg = c.image.replace('/fr/', '/en/');
      if (enImg !== c.image && await exists(`${enImg}/low.webp`)) { c.image = enImg; c.lang = 'en'; return; }
      c.noImage = true;
    });
  }
}
await mapLimit(checks, 32, fn => fn());
const broken = sets.flatMap(s => s.cards.filter(c => c.noImage).map(c => c.id));
console.log(`${broken.length} carte(s) sans aucune image${broken.length ? ` (retirées des boosters) : ${broken.join(', ')}` : ''}`);

// --merge : on garde les autres extensions déjà dans data/cards.json
if (process.argv.includes('--merge') && fs.existsSync(OUT)) {
  const mine = new Set(sets.map(s => s.id));
  const before = JSON.parse(fs.readFileSync(OUT, 'utf8')).sets.filter(s => !mine.has(s.id));
  console.log(`Fusion : ${before.length} extensions déjà présentes gardées`);
  sets.push(...before);
}
// Les plus récentes d'abord
sets.sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
if (!sets.length) throw new Error('Aucune extension utilisable, rien n\'a été écrit.');

const total = sets.reduce((n, s) => n + s.cards.length, 0);
const en = sets.reduce((n, s) => n + s.cards.filter(c => c.lang === 'en').length, 0);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ source: 'TCGdex', builtAt: new Date().toISOString(), sets }));
console.log(`OK : ${sets.length} extensions, ${total} cartes (${en} avec image anglaise) écrites dans data/cards.json`);
