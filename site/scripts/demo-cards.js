// Catalogue de démonstration (sans internet, sans images) pour tester le site.
// Pour les vraies cartes : npm run cards
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cards.json');
const names = ['Bulbizarre', 'Salamèche', 'Carapuce', 'Pikachu', 'Évoli', 'Ronflex', 'Mewtwo', 'Dracaufeu', 'Lucario',
  'Gardevoir', 'Rayquaza', 'Togepi', 'Goupix', 'Psykokwak', 'Magicarpe', 'Léviator', 'Ectoplasma', 'Mimiqui',
  'Pyrobut', 'Arcanin', 'Tortank', 'Florizarre', 'Noctali', 'Mentali', 'Givrali', 'Phyllali', 'Lokhlass', 'Dracolosse',
  'Kaiminus', 'Germignon', 'Héricendre', 'Zorua', 'Miaouss', 'Rondoudou', 'Racaillou', 'Onix'];
const plan = [['C', 'Commune', 14], ['U', 'Peu Commune', 9], ['R', 'Rare', 6], ['H', 'Holo Rare', 4], ['X', 'Ultra Rare', 3]];

const sets = ['Écarlate Démo', 'Violet Démo'].map((setName, si) => {
  let n = 0;
  const cards = [];
  for (const [tier, rarity, count] of plan) {
    for (let i = 0; i < count; i++) {
      const name = names[(n * 7 + si * 5) % names.length] + (tier === 'X' ? '-ex' : '');
      n++;
      cards.push({ id: `demo${si + 1}-${n}`, name, number: String(n), image: null, rarity, tier });
    }
  }
  return { id: `demo${si + 1}`, name: setName, logo: null, symbol: null, cards };
});

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ source: 'demo', sets }));
console.log('Catalogue de démo écrit dans data/cards.json');
