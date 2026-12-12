// Prix du marché des cartes (Cardmarket, en euros) via l'API gratuite TCGdex.
// C'est la « tendance » Cardmarket : toutes langues et états confondus (Cardmarket ne publie pas
// en accès libre de prix filtrés « français, near mint »). Les cartes TCG Pocket n'ont pas de prix.
// Fichier : data/prix.json = { updatedAt, prices: { idCarte: euros } }
import fs from 'node:fs';

const API = 'https://api.tcgdex.net/v2';

async function get(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries) return null;
      await new Promise(r => setTimeout(r, 1500 * i));
    }
  }
}

// Prix retenu : tendance, sinon moyenne 30 jours, sinon moyenne (version normale puis holo)
export function pickPrice(cm) {
  if (!cm) return null;
  for (const k of ['trend', 'avg30', 'avg', 'trend-holo', 'avg30-holo', 'avg-holo']) {
    const v = Number(cm[k]);
    if (v > 0) return Math.round(v * 100) / 100;
  }
  return null;
}

export function loadPrices(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// cards : [{ id, lang, serie }] ; renvoie { idCarte: euros } (cartes sans prix absentes)
export async function fetchPrices(cards, { limit = 6, onProgress } = {}) {
  const todo = cards.filter(c => c.serie !== 'tcgp');
  const prices = {};
  let i = 0, done = 0;
  const worker = async () => {
    while (i < todo.length) {
      const c = todo[i++];
      const d = await get(`${API}/${c.lang ? 'en' : 'fr'}/cards/${encodeURIComponent(c.id)}`)
        || (c.lang ? null : await get(`${API}/en/cards/${encodeURIComponent(c.id)}`));
      const p = pickPrice(d?.pricing?.cardmarket);
      if (p) prices[c.id] = p;
      // TCGdex en panne : on arrête tout de suite au lieu d'insister sur 17 000 cartes
      if (done >= 300 && !Object.keys(prices).length) throw new Error('aucun prix reçu, TCGdex est peut-être en panne');
      if (++done % 500 === 0) onProgress?.(done, todo.length);
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return prices;
}

export function savePrices(file, prices) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), prices }));
  fs.renameSync(tmp, file);
}
