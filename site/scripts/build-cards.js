// Télécharge les vraies cartes Pokémon (en français) depuis l'API gratuite TCGdex.
// Usage :
//   node scripts/build-cards.js              -> les 6 extensions les plus récentes
//   node scripts/build-cards.js sv08 sv09    -> extensions précises (ids TCGdex)
//   node scripts/build-cards.js --last 10    -> les 10 plus récentes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tierFromRarity } from '../economy.js';

const API = 'https://api.tcgdex.net/v2/fr';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cards.json');

async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await new Promise(r => setTimeout(r, 800 * i));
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

const args = process.argv.slice(2);
let ids = args.filter(a => !a.startsWith('--') && !/^\d+$/.test(a));
const lastIdx = args.indexOf('--last');
const last = lastIdx >= 0 ? Number(args[lastIdx + 1]) : 6;

// Sans liste précise : on part des plus récentes et on remonte jusqu'à en avoir `last` utilisables
const auto = !ids.length;
if (auto) {
  const all = await get(`${API}/sets`);
  // Les extensions de l'API sont rangées de la plus ancienne à la plus récente
  ids = all.filter(s => (s.cardCount?.official || 0) >= 40 && !/^(tcgp|A\d|P-A)/i.test(s.id)).map(s => s.id).reverse();
}
const MIN_CARDS = 40; // une extension dont TCGdex n'a pas encore les images est ignorée

const sets = [];
for (const id of ids) {
  if (auto && sets.length >= last) break;
  const s = await get(`${API}/sets/${id}`);
  const withImage = s.cards.filter(c => c.image);
  if (withImage.length < MIN_CARDS) {
    console.log(`${s.name} : ${withImage.length} cartes avec image, ignorée`);
    continue;
  }
  process.stdout.write(`${s.name} (${withImage.length} cartes)… `);
  const cards = await mapLimit(withImage, 8, async c => {
    const d = await get(`${API}/cards/${c.id}`);
    return { id: c.id, name: c.name, number: c.localId, image: c.image, rarity: d.rarity || 'Commune', tier: tierFromRarity(d.rarity) };
  });
  const count = cards.reduce((m, c) => (m[c.tier] = (m[c.tier] || 0) + 1, m), {});
  console.log(JSON.stringify(count));
  sets.push({ id: s.id, name: s.name, logo: s.logo ? `${s.logo}.webp` : null, symbol: s.symbol ? `${s.symbol}.webp` : null, cards });
}

if (auto) sets.reverse(); // de la plus ancienne à la plus récente, comme l'API
if (!sets.length) throw new Error('Aucune extension utilisable, rien n\'a été écrit.');

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ source: 'TCGdex', builtAt: new Date().toISOString(), sets }));
console.log(`OK : ${sets.length} extensions écrites dans data/cards.json`);
