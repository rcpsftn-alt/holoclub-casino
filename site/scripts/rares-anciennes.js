// Raretés des vieilles extensions (Set de Base, Neo, EX, POP…).
// TCGdex y classe toutes les rares en « Rare », holo ou non. On les sépare ici :
//  - « ☆ » (Pokémon Star / étoile dorée)      -> Ultra rare
//  - « brillant » (Pokémon Shining de Neo)   -> Ultra rare (« lumineux » = Pokémon Light, rare normale)
//  - « ex » minuscule (ère EX, POP)          -> Double rare (Rare Holo ex)
//  - imprimée seulement en holo (variants)   -> Rare holo
//
// Usage seul (corrige data/cards.json sans tout retélécharger) : node scripts/rares-anciennes.js
// Aussi appelé par build-cards.js pendant la construction du catalogue.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classFromRarity, CLASS_TIER } from '../economy.js';

const API = 'https://api.tcgdex.net/v2';
const HOLO_CLASSES = ['RH', 'H1', 'UR', 'IR', 'SIR', 'SH', 'HR'];

function setRarity(c, rarity, cls) {
  c.rarity = rarity;
  c.cls = cls;
  c.tier = CLASS_TIER[cls];
}

// Une extension est concernée si aucune de ses cartes n'est holo ou mieux
export const needsFix = s => !s.cards.some(c => HOLO_CLASSES.includes(c.cls || classFromRarity(c.rarity)));

export async function fixOldRares(sets, get, mapLimit) {
  const todo = [];
  for (const s of sets.filter(needsFix)) {
    for (const c of s.cards) {
      if (c.rarity !== 'Rare') continue;
      if (/☆/.test(c.name)) setRarity(c, 'Rare Holo Étoile', 'UR');
      else if (/\bbrillante?\b/i.test(c.name)) setRarity(c, 'Rare Brillante', 'UR');
      else if (/\sex(\s|$)/.test(c.name)) setRarity(c, 'Rare Holo ex', 'H1');
      else todo.push(c);
    }
  }
  // Les autres rares : holo si la carte n'existe qu'en version holo
  await mapLimit(todo, 8, async c => {
    const d = await get(`${API}/fr/cards/${encodeURIComponent(c.id)}`);
    if (d?.variants?.holo && !d.variants.normal) setRarity(c, 'Rare Holo', 'RH');
  });
  const changed = sets.filter(needsFix).length;
  return { checked: todo.length, stillFlat: changed };
}

// Lancement direct : corrige le catalogue existant
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cards.json');
  const cat = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const get = async url => {
    for (let i = 1; ; i++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
      } catch (e) {
        if (i >= 4) throw new Error(`${url} : ${e.message}`);
        await new Promise(r => setTimeout(r, 1000 * i));
      }
    }
  };
  const mapLimit = async (items, limit, fn) => {
    let next = 0;
    await Promise.all(Array.from({ length: limit }, async () => { while (next < items.length) await fn(items[next++]); }));
  };
  const before = cat.sets.filter(needsFix).map(s => s.id);
  const r = await fixOldRares(cat.sets, get, mapLimit);
  for (const s of cat.sets.filter(x => before.includes(x.id))) {
    const n = {};
    for (const c of s.cards) n[c.cls] = (n[c.cls] || 0) + 1;
    console.log(`${s.name} : ${Object.entries(n).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
  fs.writeFileSync(FILE, JSON.stringify(cat));
  console.log(`OK : ${r.checked} rares vérifiées, ${r.stillFlat} extension(s) encore sans holo`);
}
