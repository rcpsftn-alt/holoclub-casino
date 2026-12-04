// Raretés des vieilles extensions (Set de Base, Neo, EX, POP, Noir et Blanc, XY, Soleil et Lune…).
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

// Une extension est concernée si elle a des « Rare » mais aucune « Rare holo » (Base à Soleil et Lune).
// Écarlate et Violet / Méga-Évolution : pas de rare holo dans ces séries, rien à faire.
const MODERN = new Set(['sv', 'me', 'tcgp']);
export const needsFix = s => !MODERN.has(s.serie) && s.id !== '30th'
  && s.cards.some(c => c.rarity === 'Rare') && !s.cards.some(c => (c.cls || classFromRarity(c.rarity)) === 'RH');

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
  // Toujours sans rare holo (Soleil et Lune, XY… : TCGdex marque tout « normal ») : raretés anglaises de pokemontcg.io
  const ptcg = await fixFromPokemonTcgIo(sets.filter(needsFix));
  const changed = sets.filter(needsFix).length;
  return { checked: todo.length, ptcg, stillFlat: changed };
}

// Raretés anglaises de pokemontcg.io (mêmes identifiants d'extension et numéros que TCGdex pour ces séries)
const PTCG = {
  'Common': ['Commune', 'C'], 'Uncommon': ['Peu Commune', 'U'], 'Rare': ['Rare', 'R'],
  'Rare Holo': ['Rare Holo', 'RH'],
  'Rare Holo EX': ['Rare Holo EX', 'H1'], 'Rare Holo GX': ['Rare Holo GX', 'H1'], 'Rare Holo V': ['Rare Holo V', 'H1'],
  'Rare Holo LV.X': ['Rare Holo LV.X', 'H1'], 'Rare BREAK': ['Rare TURBO', 'H1'], 'Rare Prime': ['Rare Prime', 'H1'],
  'Rare Prism Star': ['Rare Prisme', 'H1'], 'LEGEND': ['Légende', 'H1'], 'Rare ACE': ['Rare HIGH-TECH', 'H1'], 'Amazing Rare': ['Magnifique', 'H1'],
  'Rare Ultra': ['Ultra Rare', 'UR'], 'Rare Shining': ['Rare Brillante', 'UR'], 'Rare Holo Star': ['Rare Holo Étoile', 'UR'],
  'Rare Shiny': ['Chromatique', 'SH'], 'Rare Shiny GX': ['Chromatique GX', 'SH'], 'Shiny Rare': ['Chromatique', 'SH'],
  'Rare Secret': ['Rare Secrète', 'HR'], 'Rare Rainbow': ['Rare Arc-en-ciel', 'HR'],
};
async function getPtcg(url) {
  for (let i = 1; i <= 6; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise(r => setTimeout(r, 2000 * i)); // l'API renvoie parfois 502, on réessaie
  }
  return null;
}
export async function fixFromPokemonTcgIo(sets) {
  let fixed = 0;
  for (const s of sets) {
    const prefixes = [...new Set(s.cards.map(c => c.id.slice(0, c.id.lastIndexOf('-'))))];
    for (const prefix of prefixes) {
      const byNum = new Map();
      for (let page = 1; page <= 4; page++) {
        const d = await getPtcg(`https://api.pokemontcg.io/v2/cards?q=set.id:${encodeURIComponent(prefix)}&select=number,rarity&pageSize=250&page=${page}`);
        for (const c of d?.data || []) byNum.set(String(c.number).toLowerCase(), c.rarity);
        if (!d || d.data.length < 250) break;
      }
      for (const c of s.cards.filter(c => c.id.startsWith(`${prefix}-`))) {
        const m = PTCG[byNum.get(String(c.number).toLowerCase())];
        if (m && m[1] !== c.cls) { setRarity(c, m[0], m[1]); fixed++; }
      }
    }
  }
  return fixed;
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
  console.log(`OK : ${r.checked} rares vérifiées (TCGdex), ${r.ptcg} cartes corrigées (pokemontcg.io), ${r.stillFlat} extension(s) encore sans holo`);
}
