// Retire les cartes Énergie des classeurs (une seule fois, après les avoir retirées de data/cards.json).
// Chaque énergie possédée est remboursée à sa valeur de revente, en Poképièces (ledger : « retrait-energies »).
// Retirées aussi : vitrines, wishlists, cadenas, journal des grosses cartes (fil). Les échanges en attente
// qui contiennent une énergie sont annulés.
// Usage (site arrêté) : node scripts/retirer-energies.js            -> montre ce qui serait fait
//                       node scripts/retirer-energies.js --appliquer -> le fait
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SELL_VALUE, classFromRarity } from '../economy.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPLY = process.argv.includes('--appliquer');
const r = await fetch(`https://api.tcgdex.net/v2/fr/cards?category=${encodeURIComponent('Énergie')}`);
if (!r.ok) throw new Error(`TCGdex : HTTP ${r.status}`);
const energies = await r.json();
const rarity = new Map();
for (const c of energies) rarity.set(c.id, null);
if (!rarity.size) throw new Error('Aucune énergie reçue de TCGdex');

const db = new DatabaseSync(path.join(ROOT, 'data', 'holoclub.db'));
db.exec('CREATE TEMP TABLE e (id TEXT PRIMARY KEY)');
const ins = db.prepare('INSERT INTO e VALUES (?)');
for (const id of rarity.keys()) ins.run(id);

// Classe de rareté : depuis l'ancien catalogue (les énergies n'y sont plus dans le nouveau)
const { default: old } = await import(path.join(ROOT, 'data', 'cards.avant-energies.json'), { with: { type: 'json' } });
const cls = new Map(old.sets.flatMap(s => s.cards.map(c => [c.id, c.cls || classFromRarity(c.rarity)])));

const owned = db.prepare('SELECT o.user_id, u.name, o.card_id, o.qty FROM owned o JOIN users u ON u.id = o.user_id WHERE o.card_id IN (SELECT id FROM e)').all();
const refund = new Map();
for (const o of owned) {
  const v = (SELL_VALUE[cls.get(o.card_id)] ?? SELL_VALUE.C) * o.qty;
  const cur = refund.get(o.user_id) || { name: o.name, cards: 0, pp: 0 };
  cur.cards += o.qty; cur.pp += v;
  refund.set(o.user_id, cur);
}
const pendingTrades = db.prepare("SELECT id, give, want FROM trades WHERE status = 'pending'").all()
  .filter(t => [...JSON.parse(t.give), ...JSON.parse(t.want)].some(([id]) => rarity.has(id)));
const count = t => db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE card_id IN (SELECT id FROM e)`).get().n;

console.log(`Énergies possédées : ${owned.reduce((n, o) => n + o.qty, 0)} cartes chez ${refund.size} joueur(s)`);
for (const [, x] of refund) console.log(`  ${x.name} : ${x.cards} énergie(s) → +${x.pp} Poképièces`);
console.log(`Vitrine : ${count('showcase')} · wishlist : ${count('wishlist')} · cadenas : ${count('locks')} · fil : ${count('pulls')} · échanges annulés : ${pendingTrades.length}`);
if (!APPLY) { console.log('\n(Rien n\'a été modifié. Relance avec --appliquer.)'); process.exit(0); }

db.exec('BEGIN IMMEDIATE');
try {
  const now = Date.now();
  const addPP = db.prepare('UPDATE users SET pokepieces = pokepieces + ? WHERE id = ?');
  const ledger = db.prepare("INSERT INTO ledger (user_id, delta, currency, reason, created_at) VALUES (?, ?, 'pp', 'retrait-energies', ?)");
  for (const [userId, x] of refund) if (x.pp > 0) { addPP.run(x.pp, userId); ledger.run(userId, x.pp, now); }
  for (const t of ['owned', 'showcase', 'wishlist', 'locks', 'pulls']) db.exec(`DELETE FROM ${t} WHERE card_id IN (SELECT id FROM e)`);
  const cancel = db.prepare("UPDATE trades SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'");
  for (const t of pendingTrades) cancel.run(now, t.id);
  db.exec('COMMIT');
  console.log('\nFait.');
} catch (e) { db.exec('ROLLBACK'); throw e; }
