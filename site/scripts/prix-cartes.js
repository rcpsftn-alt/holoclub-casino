// Télécharge les prix Cardmarket (tendance, en euros) de toutes les cartes du catalogue -> data/prix.json
// Usage : node scripts/prix-cartes.js   (le serveur le refait seul chaque semaine)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchPrices, savePrices } from '../prices.js';

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const { sets } = JSON.parse(fs.readFileSync(path.join(DATA, 'cards.json'), 'utf8'));
const cards = sets.flatMap(s => s.cards.map(c => ({ id: c.id, lang: c.lang, serie: s.serie })));
const t = Date.now();
const prices = await fetchPrices(cards, { limit: 8, onProgress: (n, tot) => console.log(`${n} / ${tot}`) });
savePrices(path.join(DATA, 'prix.json'), prices);
console.log(`${Object.keys(prices).length} prix enregistrés en ${Math.round((Date.now() - t) / 1000)} s`);
