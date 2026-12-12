// HoloClub — serveur du site. Node 22+, zéro dépendance.
// Le site est la seule source de vérité pour les deux monnaies et les cartes :
//  - coins      = CasinoCoins (casino Discord)
//  - pokepieces = Poképièces (boosters du site)
// Le bot Discord passe par /api/bot/* avec la clé BOT_SECRET.
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { loadPrices, fetchPrices, savePrices } from './prices.js';
import {
  START_COINS, DAILY_COINS, START_POKE, DAILY_POKE, DAILY_COOLDOWN_MS, CONVERT_RATE, CONVERT_MIN, CONVERT_DAY_MAX,
  FREE_PACK_EVERY_MS, FREE_PACK_MAX, FREE_PACK_START,
  SELL_VALUE, TIER_LABEL, CLASS_LABEL, CLASS_TIER, classFromRarity, classLabel, packFor, drawPack, pickCard, NO_REPEAT_TIERS, packStats, slotOdds, MYSTERY,
} from './economy.js';
import {
  PITY_MAX, PITY_CLASSES, PITY_RESET, GOLD_LAST_SLOT, GOLD_FALLBACK, STREAK_REWARDS,
  GOD_PACK_ONE_IN, GOD_SLOT, GOD_LAST_SLOT, GOD_FALLBACK, HUNT_REWARD, HUNT_CLASSES, HUNT_ODDS, LUCK_MIN_PACKS,
  DAILY_MISSIONS, DAILY_BONUS, WEEKLY_MISSIONS, WEEKLY_BONUS, ACHIEVEMENTS,
  THEME_SLOTS, THEME_MIN_CARDS, THEME_POKEMON, SET_MILESTONES, setMilestoneReward, AUCTION,
  EVENT_KINDS, EVENT_HOLO_ONE_IN, EVENT_HOLO_SLOT, EVENT_HOLO_FALLBACK, EVENT_PROMO,
} from './progression.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
for (const envFile of [path.join(ROOT, '.env'), path.join(ROOT, '..', '.env')]) {
  if (fs.existsSync(envFile)) { process.loadEnvFile(envFile); break; }
}

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const BOT_SECRET = process.env.BOT_SECRET || '';
const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || '';
// Annonces du bot HoloClub (god packs, chasse de la semaine) dans un salon Discord
const DISCORD_TOKEN = process.env.DISCORD_TOKEN || '';
const ANNOUNCE_CHANNEL = process.env.DISCORD_ANNOUNCE_CHANNEL || '';
const DEV_LOGIN = process.env.DEV_LOGIN === '1';
// Comptes admin (identifiants Discord séparés par des virgules) : panneau Admin du site
const ADMINS = new Set((process.env.ADMIN_DISCORD_IDS || '').split(',').map(s => s.trim()).filter(Boolean));
const SECURE_COOKIE = PUBLIC_URL.startsWith('https://');
const SESSION_DAYS = 30;
// Adresse de retour Discord. Par défaut <PUBLIC_URL>/auth/callback ; avec l'adresse fixe
// (pages/callback.html sur GitHub Pages), elle ne change plus quand le tunnel change d'adresse.
const OAUTH_REDIRECT = process.env.OAUTH_REDIRECT_URI || `${PUBLIC_URL}/auth/callback`;
// Lien à donner aux joueurs : l'adresse fixe si elle existe (elle ne change pas avec le tunnel)
const SHARE_URL = process.env.OAUTH_REDIRECT_URI ? process.env.OAUTH_REDIRECT_URI.replace(/callback\.html$/, '') : PUBLIC_URL;
// Casino externe (bot Lecaz) : ses jetons sont les CasinoCoins. Sans ces deux variables,
// le site garde ses propres CasinoCoins (colonne users.coins) comme avant.
const LECAZ_URL = (process.env.LECAZ_URL || '').replace(/\/$/, '');
const LECAZ_SECRET = process.env.LECAZ_SECRET || '';
const LECAZ = Boolean(LECAZ_URL && LECAZ_SECRET.length >= 24);

if (!BOT_SECRET || BOT_SECRET.length < 24) {
  console.warn('⚠️  BOT_SECRET absent ou trop court (24 caractères min.) : l\'API du bot est désactivée.');
}

// ---------- Cartes ----------
const CARDS_FILE = path.join(ROOT, 'data', 'cards.json');
if (!fs.existsSync(CARDS_FILE)) {
  console.error('Pas de data/cards.json. Lance "npm run cards" (vraies cartes TCGdex) ou "npm run demo-cards".');
  process.exit(1);
}
// Un booster revendu en entier rapporte au plus cette part de son prix (au-delà, on baisse les petites cartes)
const MAX_RESALE = 0.5;
const SMALL_CARDS = new Set(['C', 'U', 'R', 'RH', 'PIKA']);
const catalog = JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8'));
const CARD = new Map();       // id -> carte
const SET = new Map();        // id -> extension
const POOLS = new Map();      // setId -> { C: [cartes], U: [...], IR: [...], ... }
// Une extension sans carte ferait planter les tirages : on l'écarte
catalog.sets = catalog.sets.filter(s => s.cards?.length);
for (const set of catalog.sets) {
  SET.set(set.id, set);
  const pools = {};
  for (const c of set.cards) {
    c.setId = set.id;
    c.cls ||= classFromRarity(c.rarity);
    c.tier = CLASS_TIER[c.cls];
    CARD.set(c.id, c);
    if (!c.noImage) (pools[c.cls] ||= []).push(c); // une carte sans image ne sort pas des boosters
  }
  POOLS.set(set.id, pools);
  // Structure du booster et chances exactes (les mêmes que celles utilisées pour le tirage)
  set.pack = packFor(set);
  const { classChance, cardChance } = packStats(set.pack, pools);
  for (const c of set.cards) c.odds = cardChance[c.cls] || 0;
  // Revente : une rareté garantie dans chaque booster (Pikachu des 30 ans, rares de Célébrations…) se revend
  // comme une commune, sinon ouvrir puis revendre rapporterait plus que le prix du booster.
  const guaranteed = new Set(set.pack.slots.map(sl => Object.entries(slotOdds(sl, pools, set.pack.fixed))).filter(o => o.length === 1).map(o => o[0][0]));
  set.sell = Object.fromEntries(Object.keys(pools).map(k => [k, guaranteed.has(k) ? Math.min(SELL_VALUE[k], SELL_VALUE.C) : SELL_VALUE[k]]));
  // Plafond : revendre tout un booster rapporte au plus MAX_RESALE de son prix. Si l'extension dépasse,
  // on baisse seulement les petites cartes (communes, peu communes, rares, holos) ; les grosses gardent leur valeur.
  const slotOddsAll = set.pack.slots.map(sl => Object.entries(slotOdds(sl, pools, set.pack.fixed)));
  const resaleOf = keep => slotOddsAll.reduce((n, o) => n + o.reduce((m, [k, p]) => m + (keep(k) ? p * set.sell[k] : 0), 0), 0);
  const target = set.pack.price * MAX_RESALE;
  const lowEv = resaleOf(k => SMALL_CARDS.has(k)), highEv = resaleOf(k => !SMALL_CARDS.has(k));
  if (lowEv + highEv > target && lowEv > 0) {
    const f = Math.max(0, (target - highEv) / lowEv);
    for (const k of SMALL_CARDS) if (set.sell[k] !== undefined) set.sell[k] = Math.max(1, Math.floor(set.sell[k] * f));
  }
  for (const c of set.cards) c.sell = set.sell[c.cls] ?? SELL_VALUE[c.cls];
  set.resale = resaleOf(() => true);
  if (set.resale > target + 1) console.warn(`⚠️  ${set.name} : la revente d'un booster rapporte ${Math.round(set.resale)} pour un prix de ${set.pack.price}`);
  set.rates = Object.entries(classChance)
    .sort(([a], [b]) => Object.keys(CLASS_LABEL).indexOf(a) - Object.keys(CLASS_LABEL).indexOf(b))
    .map(([cls, chance]) => ({ cls, label: classLabel(cls, set.serie), chance, count: pools[cls].length }));
}
console.log(`Catalogue : ${SET.size} extensions, ${CARD.size} cartes`);

// Booster Mystère : une extension virtuelle dont les pools réunissent toutes les extensions
const MYSTERY_SET = (() => {
  const cards = [...CARD.values()].filter(c => !c.noImage && !MYSTERY.exclude.includes(c.cls));
  const pools = {};
  for (const c of cards) (pools[c.cls] ||= []).push(c);
  const set = { id: MYSTERY.id, name: MYSTERY.name, cards, logo: null };
  set.pack = packFor(set);
  POOLS.set(set.id, pools);
  const { classChance } = packStats(set.pack, pools);
  set.rates = Object.entries(classChance)
    .sort(([a], [b]) => Object.keys(CLASS_LABEL).indexOf(a) - Object.keys(CLASS_LABEL).indexOf(b))
    .map(([cls, chance]) => ({ cls, label: CLASS_LABEL[cls], chance, count: pools[cls].length }));
  return set;
})();

// Booster du jour : pour chaque Pokémon de la liste, toutes ses cartes (toutes extensions confondues)
const fold = t => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const THEMES = [...new Set(THEME_POKEMON)].map(name => {
  const n = fold(name);
  const cards = [...CARD.values()].filter(c => {
    if (c.noImage) return false;
    const f = fold(c.name);
    return f.startsWith(n) && !/[a-z0-9]/.test(f.charAt(n.length)); // « Mew » ne prend pas « Mewtwo »
  });
  const pools = {};
  for (const c of cards) (pools[c.cls] ||= []).push(c);
  return { name, cards, pools, slots: THEME_SLOTS, size: THEME_SLOTS.length };
}).filter(t => t.cards.length >= THEME_MIN_CARDS);
console.log(`Booster du jour : ${THEMES.length} Pokémon possibles`);

// Indice de chance : nombre moyen de grosses cartes (ultra rare ou mieux) et de très grosses (SIR, hyper rare, RGB)
// par booster de chaque extension, avec les mêmes taux que le tirage
const LUCK_TOP = new Set(['SIR', 'HR', 'RGB']);
const EXPECT = new Map();
for (const s of [...SET.values(), MYSTERY_SET]) {
  let x = 0, top = 0;
  for (const sl of s.pack.slots) {
    for (const [k, p] of Object.entries(slotOdds(sl, POOLS.get(s.id), s.pack.fixed))) {
      if (CLASS_TIER[k] === 'X') x += p;
      if (LUCK_TOP.has(k)) top += p;
    }
  }
  EXPECT.set(s.id, { x, top });
}

// ---------- Base de données ----------
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
const db = new DatabaseSync(path.join(ROOT, 'data', 'holoclub.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    discord_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    avatar TEXT,
    coins INTEGER NOT NULL CHECK (coins >= 0),
    pokepieces INTEGER NOT NULL DEFAULT 0 CHECK (pokepieces >= 0),
    last_daily INTEGER NOT NULL DEFAULT 0,
    last_daily_poke INTEGER NOT NULL DEFAULT 0,
    free_packs INTEGER NOT NULL DEFAULT 0,
    free_packs_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS owned (
    user_id INTEGER NOT NULL REFERENCES users(id),
    card_id TEXT NOT NULL,
    qty INTEGER NOT NULL,
    PRIMARY KEY (user_id, card_id)
  );
  CREATE TABLE IF NOT EXISTS ledger (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    delta INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'cc',
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pulls (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    card_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS opens (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    set_id TEXT NOT NULL,
    count INTEGER NOT NULL,
    free_used INTEGER NOT NULL DEFAULT 0,
    paid_pp INTEGER NOT NULL DEFAULT 0,
    cards TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS opens_user ON opens(user_id, id);
  CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, created_at);
  CREATE TABLE IF NOT EXISTS showcase (
    user_id INTEGER NOT NULL REFERENCES users(id),
    slot INTEGER NOT NULL,
    card_id TEXT NOT NULL,
    PRIMARY KEY (user_id, slot)
  );
  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY,
    from_user INTEGER NOT NULL REFERENCES users(id),
    to_user INTEGER NOT NULL REFERENCES users(id),
    give TEXT NOT NULL,          -- cartes proposées par from_user : [[card_id, qty], ...]
    want TEXT NOT NULL,          -- cartes demandées à to_user
    give_pp INTEGER NOT NULL DEFAULT 0,
    want_pp INTEGER NOT NULL DEFAULT 0,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'pending', -- pending, accepted, refused, cancelled
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS trades_to ON trades(to_user, status);
  CREATE INDEX IF NOT EXISTS trades_from ON trades(from_user, status);
  CREATE TABLE IF NOT EXISTS claims (
    user_id INTEGER NOT NULL REFERENCES users(id),
    key TEXT NOT NULL,
    period TEXT NOT NULL,     -- jour (AAAA-MM-JJ), semaine (W + lundi) ou « always » pour les succès
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key, period)
  );
  CREATE TABLE IF NOT EXISTS wishlist (
    user_id INTEGER NOT NULL REFERENCES users(id),
    card_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, card_id)
  );
  CREATE TABLE IF NOT EXISTS fav_sets (
    user_id INTEGER NOT NULL REFERENCES users(id),
    set_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, set_id)
  );
  CREATE TABLE IF NOT EXISTS locks (
    user_id INTEGER NOT NULL REFERENCES users(id),
    card_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, card_id)
  );
  CREATE TABLE IF NOT EXISTS hunts (
    week TEXT PRIMARY KEY,
    card_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    winner_id INTEGER REFERENCES users(id),
    won_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS god_packs (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    set_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  -- Boosters offerts utilisables seulement sur une extension précise (airdrops, voir SET_GIFTS)
  CREATE TABLE IF NOT EXISTS set_packs (
    user_id INTEGER NOT NULL REFERENCES users(id),
    set_id TEXT NOT NULL,
    n INTEGER NOT NULL CHECK (n >= 0),
    PRIMARY KEY (user_id, set_id)
  );
  -- Enchères : la carte est retirée du classeur du vendeur pendant la vente, l'offre en tête est déjà débitée
  CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY,
    seller_id INTEGER NOT NULL REFERENCES users(id),
    card_id TEXT NOT NULL,
    start_price INTEGER NOT NULL,
    top_bid INTEGER,
    top_bidder INTEGER REFERENCES users(id),
    bids INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open', -- open, sold, unsold, cancelled
    ends_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS auctions_status ON auctions(status, ends_at);
  CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  -- Événements temporaires (voir EVENT_KINDS) ; set_id NULL = toutes les extensions
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    set_id TEXT,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    created_by INTEGER REFERENCES users(id),
    created_at INTEGER NOT NULL
  );
  -- Annonces automatiques déjà faites (podium de la semaine…), pour ne pas les refaire
  CREATE TABLE IF NOT EXISTS announces (
    key TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_log (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER NOT NULL REFERENCES users(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    pokepieces INTEGER NOT NULL DEFAULT 0,
    free_packs INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    created_at INTEGER NOT NULL
  );
`);

// Migration d'une base créée avant les Poképièces : on ajoute les colonnes manquantes.
{
  const has = (table, col) => db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
  if (!has('users', 'pokepieces')) {
    db.exec(`ALTER TABLE users ADD COLUMN pokepieces INTEGER NOT NULL DEFAULT 0 CHECK (pokepieces >= 0);
             ALTER TABLE users ADD COLUMN last_daily_poke INTEGER NOT NULL DEFAULT 0;`);
    db.prepare('UPDATE users SET pokepieces = ?').run(START_POKE);
    console.log(`Migration : Poképièces ajoutées (${START_POKE} par joueur existant).`);
  }
  if (!has('ledger', 'currency')) db.exec(`ALTER TABLE ledger ADD COLUMN currency TEXT NOT NULL DEFAULT 'cc'`);
  // Journal des ouvertures : on reprend les anciennes ouvertures payées depuis le ledger (sans le détail des cartes)
  if (!db.prepare('SELECT 1 FROM opens LIMIT 1').get()) {
    db.exec(`INSERT INTO opens (user_id, set_id, count, free_used, paid_pp, cards, created_at)
             SELECT user_id, substr(reason, 9), 1, 0, -delta, NULL, created_at FROM ledger
             WHERE currency = 'pp' AND reason LIKE 'booster:%' ORDER BY id`);
  }
  for (const [col, ddl] of [['pity', 'INTEGER NOT NULL DEFAULT 0'], ['gold_packs', 'INTEGER NOT NULL DEFAULT 0'],
    ['theme_last', "TEXT NOT NULL DEFAULT ''"], ['streak_day', 'INTEGER NOT NULL DEFAULT 0'], ['streak_last', "TEXT NOT NULL DEFAULT ''"],
    // Étiquette de modération affichée sur le profil (ex. TRICHEUR), et boosters ajoutés au compteur affiché
    // (ex. ceux annulés après une triche : le profil montre packs_bonus + les boosters réellement ouverts)
    ['badge', "TEXT NOT NULL DEFAULT ''"], ['badge_note', "TEXT NOT NULL DEFAULT ''"], ['packs_bonus', 'INTEGER NOT NULL DEFAULT 0'],
    // Couleur de l'étiquette (#rrggbb) et personnalisation du profil par le joueur (JSON : bio, couleur, bannière, type, carte fétiche)
    ['badge_color', "TEXT NOT NULL DEFAULT ''"], ['profile', "TEXT NOT NULL DEFAULT '{}'"],
    // Boosters offerts utilisables seulement sur les extensions TCG Pocket (cadeau d'arrivée de Pocket)
    ['pocket_packs', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!has('users', col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${ddl}`);
  }
  if (has('users', 'packs_shown')) { // ancienne version : nombre fixe -> écart avec le vrai compteur
    db.exec(`UPDATE users SET packs_bonus = packs_shown - (SELECT COALESCE(SUM(count), 0) FROM opens WHERE user_id = users.id)
             WHERE packs_shown IS NOT NULL;
             ALTER TABLE users DROP COLUMN packs_shown;`);
  }
  if (!has('users', 'free_packs')) {
    db.exec(`ALTER TABLE users ADD COLUMN free_packs INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE users ADD COLUMN free_packs_at INTEGER NOT NULL DEFAULT 0;`);
    db.prepare('UPDATE users SET free_packs = ?, free_packs_at = ?').run(FREE_PACK_START, Date.now());
  }
}

const q = {
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  userByDiscord: db.prepare('SELECT * FROM users WHERE discord_id = ?'),
  insertUser: db.prepare('INSERT INTO users (discord_id, name, avatar, coins, pokepieces, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  updateProfile: db.prepare('UPDATE users SET name = ?, avatar = ? WHERE id = ?'),
  addCoins: db.prepare('UPDATE users SET coins = coins + ? WHERE id = ? AND coins + ? >= 0'),
  addPoke: db.prepare('UPDATE users SET pokepieces = pokepieces + ? WHERE id = ? AND pokepieces + ? >= 0'),
  setDaily: db.prepare('UPDATE users SET last_daily = ? WHERE id = ?'),
  setDailyPoke: db.prepare('UPDATE users SET last_daily_poke = ? WHERE id = ?'),
  setFreePacks: db.prepare('UPDATE users SET free_packs = ?, free_packs_at = ? WHERE id = ?'),
  addPocket: db.prepare('UPDATE users SET pocket_packs = pocket_packs + ? WHERE id = ? AND pocket_packs + ? >= 0'),
  setPacksOf: db.prepare('SELECT set_id, n FROM set_packs WHERE user_id = ? AND n > 0'),
  setPackGet: db.prepare('SELECT n FROM set_packs WHERE user_id = ? AND set_id = ?'),
  setPackAdd: db.prepare(`INSERT INTO set_packs (user_id, set_id, n) VALUES (?, ?, ?)
                          ON CONFLICT (user_id, set_id) DO UPDATE SET n = n + excluded.n`),
  setPackUse: db.prepare('UPDATE set_packs SET n = n - ? WHERE user_id = ? AND set_id = ? AND n >= ?'),
  hasClaim: db.prepare('SELECT 1 FROM claims WHERE user_id = ? AND key = ? AND period = ?'),
  convertsSince: db.prepare(`SELECT delta, created_at FROM ledger WHERE user_id = ? AND reason = 'conversion' AND currency = 'pp'
                             AND created_at > ? ORDER BY created_at`),
  ledger: db.prepare('INSERT INTO ledger (user_id, delta, currency, reason, created_at) VALUES (?, ?, ?, ?, ?)'),
  session: db.prepare('SELECT user_id FROM sessions WHERE token = ? AND expires > ?'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  purgeSessions: db.prepare('DELETE FROM sessions WHERE expires < ?'),
  addCard: db.prepare(`INSERT INTO owned (user_id, card_id, qty) VALUES (?, ?, 1)
                       ON CONFLICT (user_id, card_id) DO UPDATE SET qty = qty + 1`),
  ownedAll: db.prepare('SELECT card_id, qty FROM owned WHERE user_id = ?'),
  ownedDoubles: db.prepare('SELECT card_id, qty FROM owned WHERE user_id = ? AND qty > 1'),
  setQty: db.prepare('UPDATE owned SET qty = ? WHERE user_id = ? AND card_id = ?'),
  insertPull: db.prepare('INSERT INTO pulls (user_id, card_id, created_at) VALUES (?, ?, ?)'),
  huntGet: db.prepare('SELECT * FROM hunts WHERE week = ?'),
  huntDelete: db.prepare('DELETE FROM hunts WHERE week = ? AND winner_id IS NULL'),
  huntInsert: db.prepare('INSERT OR IGNORE INTO hunts (week, card_id, created_at) VALUES (?, ?, ?)'),
  huntWin: db.prepare('UPDATE hunts SET winner_id = ?, won_at = ? WHERE week = ? AND winner_id IS NULL'),
  huntsWon: db.prepare('SELECT COUNT(*) AS n FROM hunts WHERE winner_id = ?'),
  insertGod: db.prepare('INSERT INTO god_packs (user_id, set_id, created_at) VALUES (?, ?, ?)'),
  godCount: db.prepare('SELECT COUNT(*) AS n FROM god_packs WHERE user_id = ?'),
  opensAfter: db.prepare('SELECT id, set_id, count, free_used, paid_pp, cards FROM opens WHERE user_id = ? AND id > ? ORDER BY id'),
  allUsers: db.prepare('SELECT id, name, avatar FROM users'),
  feed: db.prepare(`SELECT p.card_id, p.created_at, u.name, u.id AS uid FROM pulls p JOIN users u ON u.id = p.user_id
                    ORDER BY p.id DESC LIMIT 20`),
  topCoins: db.prepare('SELECT id, name, avatar, discord_id, coins FROM users ORDER BY coins DESC LIMIT 10'),
  favAdd: db.prepare('INSERT OR IGNORE INTO fav_sets (user_id, set_id, created_at) VALUES (?, ?, ?)'),
  favDel: db.prepare('DELETE FROM fav_sets WHERE user_id = ? AND set_id = ?'),
  favsOf: db.prepare('SELECT set_id FROM fav_sets WHERE user_id = ? ORDER BY created_at'),
  lockAdd: db.prepare('INSERT OR IGNORE INTO locks (user_id, card_id, created_at) VALUES (?, ?, ?)'),
  lockDel: db.prepare('DELETE FROM locks WHERE user_id = ? AND card_id = ?'),
  locksOf: db.prepare('SELECT card_id FROM locks WHERE user_id = ?'),
  lockOne: db.prepare('SELECT 1 AS x FROM locks WHERE user_id = ? AND card_id = ?'),
  ownedOne: db.prepare('SELECT qty FROM owned WHERE user_id = ? AND card_id = ?'),
  removeOwned: db.prepare('DELETE FROM owned WHERE user_id = ? AND card_id = ?'),
  showcaseOf: db.prepare('SELECT slot, card_id FROM showcase WHERE user_id = ? ORDER BY slot'),
  showcaseAdd: db.prepare('INSERT INTO showcase (user_id, slot, card_id) VALUES (?, ?, ?)'),
  showcaseDel: db.prepare('DELETE FROM showcase WHERE user_id = ? AND card_id = ?'),
  showcaseClear: db.prepare('DELETE FROM showcase WHERE user_id = ?'),
  insertTrade: db.prepare(`INSERT INTO trades (from_user, to_user, give, want, give_pp, want_pp, message, status, created_at, updated_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`),
  tradeById: db.prepare('SELECT * FROM trades WHERE id = ?'),
  setTradeStatus: db.prepare('UPDATE trades SET status = ?, updated_at = ? WHERE id = ? AND status = \'pending\''),
  tradesOf: db.prepare(`SELECT t.*, a.name AS from_name, a.avatar AS from_avatar, b.name AS to_name, b.avatar AS to_avatar
                        FROM trades t JOIN users a ON a.id = t.from_user JOIN users b ON b.id = t.to_user
                        WHERE t.from_user = ? OR t.to_user = ? ORDER BY (t.status = 'pending') DESC, t.updated_at DESC LIMIT 60`),
  pendingIn: db.prepare(`SELECT COUNT(*) AS n FROM trades WHERE to_user = ? AND status = 'pending'`),
  profileStats: db.prepare(`SELECT (SELECT COUNT(*) FROM owned WHERE user_id = ?) AS distinct_cards,
                              (SELECT COALESCE(SUM(qty), 0) FROM owned WHERE user_id = ?) AS total_cards,
                              (SELECT COALESCE(SUM(count), 0) FROM opens WHERE user_id = ?) AS packs,
                              (SELECT COUNT(*) FROM trades WHERE status = 'accepted' AND (from_user = ? OR to_user = ?)) AS trades`),
  setPity: db.prepare('UPDATE users SET pity = ? WHERE id = ?'),
  addGold: db.prepare('UPDATE users SET gold_packs = gold_packs + ? WHERE id = ? AND gold_packs + ? >= 0'),
  setThemeLast: db.prepare('UPDATE users SET theme_last = ? WHERE id = ?'),
  setStreak: db.prepare('UPDATE users SET streak_day = ?, streak_last = ? WHERE id = ?'),
  claimed: db.prepare('SELECT key FROM claims WHERE user_id = ? AND period = ?'),
  insertClaim: db.prepare('INSERT INTO claims (user_id, key, period, created_at) VALUES (?, ?, ?, ?)'),
  wishOf: db.prepare('SELECT card_id, created_at FROM wishlist WHERE user_id = ? ORDER BY created_at DESC'),
  wishAdd: db.prepare('INSERT OR IGNORE INTO wishlist (user_id, card_id, created_at) VALUES (?, ?, ?)'),
  wishDel: db.prepare('DELETE FROM wishlist WHERE user_id = ? AND card_id = ?'),
  wishSince: db.prepare('SELECT COUNT(*) AS n FROM wishlist WHERE user_id = ? AND created_at >= ?'),
  owners: db.prepare(`SELECT u.id, u.name, u.avatar, o.qty FROM owned o JOIN users u ON u.id = o.user_id
                      WHERE o.card_id = ? AND o.user_id != ? ORDER BY o.qty DESC, u.name LIMIT 30`),
  opensSince: db.prepare('SELECT count, cards FROM opens WHERE user_id = ? AND created_at >= ?'),
  tradesDoneSince: db.prepare(`SELECT COUNT(*) AS n FROM trades WHERE status = 'accepted' AND updated_at >= ? AND (from_user = ? OR to_user = ?)`),
  tradesProposedSince: db.prepare('SELECT COUNT(*) AS n FROM trades WHERE from_user = ? AND created_at >= ?'),
  pullsOf: db.prepare('SELECT card_id FROM pulls WHERE user_id = ?'),
  userPulls: db.prepare('SELECT card_id, created_at FROM pulls WHERE user_id = ? ORDER BY id DESC LIMIT 12'),
  insertOpen: db.prepare('INSERT INTO opens (user_id, set_id, count, free_used, paid_pp, cards, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  opens: db.prepare(`SELECT o.*, u.name, u.avatar FROM opens o JOIN users u ON u.id = o.user_id
                     WHERE (? IS NULL OR o.user_id = ?) AND (? IS NULL OR o.id < ?) ORDER BY o.id DESC LIMIT ?`),
  adminUsers: db.prepare(`SELECT u.*, (SELECT COUNT(*) FROM owned o WHERE o.user_id = u.id) AS distinct_cards,
                            (SELECT COALESCE(SUM(qty), 0) FROM owned o WHERE o.user_id = u.id) AS total_cards,
                            (SELECT COALESCE(SUM(count), 0) FROM opens o WHERE o.user_id = u.id) AS packs_opened,
                            (SELECT MAX(created_at) FROM opens o WHERE o.user_id = u.id) AS last_open
                          FROM users u ORDER BY u.id`),
  setBadge: db.prepare('UPDATE users SET badge = ?, badge_note = ?, badge_color = ? WHERE id = ?'),
  setProfile: db.prepare('UPDATE users SET profile = ? WHERE id = ?'),
  insertAdminLog: db.prepare('INSERT INTO admin_log (admin_id, user_id, pokepieces, free_packs, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  adminLog: db.prepare(`SELECT l.*, a.name AS admin_name, u.name AS user_name FROM admin_log l
                        JOIN users a ON a.id = l.admin_id JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 50`),
  topCards: db.prepare(`SELECT u.id, u.name, u.avatar, u.discord_id, COUNT(o.card_id) AS distinct_cards
                        FROM users u JOIN owned o ON o.user_id = u.id
                        GROUP BY u.id ORDER BY distinct_cards DESC LIMIT 10`),
  ownedEvery: db.prepare('SELECT user_id, card_id, qty FROM owned'),
  pullsSince: db.prepare('SELECT user_id, card_id FROM pulls WHERE created_at >= ? AND created_at < ?'),
  huntsByUser: db.prepare('SELECT winner_id AS id, COUNT(*) AS n FROM hunts WHERE winner_id IS NOT NULL GROUP BY winner_id'),
  godByUser: db.prepare('SELECT user_id AS id, COUNT(*) AS n FROM god_packs GROUP BY user_id'),
  announced: db.prepare('SELECT 1 FROM announces WHERE key = ?'),
  insertAnnounce: db.prepare('INSERT OR IGNORE INTO announces (key, created_at) VALUES (?, ?)'),
  // Enchères
  auctionById: db.prepare('SELECT * FROM auctions WHERE id = ?'),
  insertAuction: db.prepare('INSERT INTO auctions (seller_id, card_id, start_price, ends_at, created_at) VALUES (?, ?, ?, ?, ?)'),
  auctionsOpen: db.prepare('SELECT * FROM auctions WHERE status = \'open\' ORDER BY ends_at'),
  auctionsDue: db.prepare('SELECT id FROM auctions WHERE status = \'open\' AND ends_at <= ?'),
  auctionsClosed: db.prepare('SELECT * FROM auctions WHERE status != \'open\' ORDER BY closed_at DESC LIMIT 30'),
  auctionsMine: db.prepare(`SELECT * FROM auctions WHERE status != 'open' AND (seller_id = ? OR top_bidder = ?) ORDER BY closed_at DESC LIMIT 30`),
  auctionsOpenBy: db.prepare('SELECT COUNT(*) AS n FROM auctions WHERE seller_id = ? AND status = \'open\''),
  auctionBid: db.prepare(`UPDATE auctions SET top_bid = ?, top_bidder = ?, bids = bids + 1, ends_at = ? WHERE id = ? AND status = 'open'`),
  auctionClose: db.prepare('UPDATE auctions SET status = ?, closed_at = ? WHERE id = ? AND status = \'open\''),
  insertBid: db.prepare('INSERT INTO bids (auction_id, user_id, amount, created_at) VALUES (?, ?, ?, ?)'),
  // Événements
  eventsActive: db.prepare('SELECT * FROM events WHERE starts_at <= ? AND ends_at > ? ORDER BY ends_at'),
  eventsRecent: db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 20'),
  insertEvent: db.prepare('INSERT INTO events (kind, set_id, starts_at, ends_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
  endEvent: db.prepare('UPDATE events SET ends_at = ? WHERE id = ? AND ends_at > ?'),
};

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Change un solde de façon atomique. Refuse si le solde deviendrait négatif.
// currency : 'cc' (CasinoCoins) ou 'pp' (Poképièces).
function changeCoins(userId, delta, reason, currency = 'cc') {
  const stmt = { cc: q.addCoins, pp: q.addPoke }[currency];
  if (!stmt) throw new Error(`Monnaie inconnue : ${currency}`);
  const r = stmt.run(delta, userId, delta);
  if (r.changes === 0) throw new HttpError(400, currency === 'pp' ? 'Pas assez de Poképièces' : 'Pas assez de CasinoCoins');
  q.ledger.run(userId, delta, currency, reason, Date.now());
}

function findOrCreateUser({ discordId, name, avatar }) {
  return tx(() => {
    let user = q.userByDiscord.get(discordId);
    if (user) {
      if (user.name !== name || user.avatar !== avatar) q.updateProfile.run(name, avatar, user.id);
    } else {
      const r = q.insertUser.run(discordId, name, avatar, START_COINS, START_POKE, Date.now());
      const id = Number(r.lastInsertRowid);
      q.setFreePacks.run(FREE_PACK_START, Date.now(), id);
      q.ledger.run(id, START_COINS, 'cc', 'bienvenue', Date.now());
      q.ledger.run(id, START_POKE, 'pp', 'bienvenue', Date.now());
    }
    return q.userByDiscord.get(discordId);
  });
}

// Boosters gratuits : on compte ceux gagnés depuis free_packs_at (1 toutes les 10 min, 20 max).
// Le minuteur ne tourne que tant que le stock n'est pas plein.
function freePacksOf(u, now = Date.now()) {
  if (u.free_packs >= FREE_PACK_MAX) return { freePacks: u.free_packs, nextFreeIn: null, freeMax: FREE_PACK_MAX, freeAt: u.free_packs_at };
  const earned = Math.floor((now - u.free_packs_at) / FREE_PACK_EVERY_MS);
  const count = Math.min(FREE_PACK_MAX, u.free_packs + earned);
  const at = count >= FREE_PACK_MAX ? now : u.free_packs_at + earned * FREE_PACK_EVERY_MS;
  return { freePacks: count, nextFreeIn: count >= FREE_PACK_MAX ? null : at + FREE_PACK_EVERY_MS - now, freeMax: FREE_PACK_MAX, freeAt: at };
}

// Cadeau d'arrivée de TCG Pocket : POCKET_GIFT boosters offerts, une seule fois par compte (noté dans claims)
const POCKET_GIFT = 50, POCKET_GIFT_KEY = 'cadeau-pocket';
// Airdrops : boosters offerts sur une extension précise, récupérés une seule fois par compte via un pop-up (noté dans claims)
const SET_GIFTS = [
  { key: 'airdrop-flamme-blanche', setId: 'sv10.5w', n: 67, text: 'Pour vous aider pour la chasse de la semaine !' },
].filter(g => SET.has(g.setId));
const setPacksMap = userId => Object.fromEntries(q.setPacksOf.all(userId).map(r => [r.set_id, r.n]));
function setGiftFor(userId) {
  const g = SET_GIFTS.find(g => !q.hasClaim.get(userId, g.key, 'always'));
  return g ? { key: g.key, setId: g.setId, setName: SET.get(g.setId).name, n: g.n, text: g.text } : null;
}

// Plafond de conversion : CONVERT_DAY_MAX CasinoCoins sur 24 h glissantes (compté depuis les Poképièces créditées)
const CONVERT_WINDOW_MS = 24 * 60 * 60 * 1000;
const convertPending = new Map(); // conversions Lecaz en cours : le débit Lecaz est asynchrone, on réserve le montant
function convertRoom(userId, now = Date.now()) {
  const rows = q.convertsSince.all(userId, now - CONVERT_WINDOW_MS);
  const used = rows.reduce((s, r) => s + r.delta * CONVERT_RATE, 0) + (convertPending.get(userId) || 0);
  const left = Math.max(0, CONVERT_DAY_MAX - used);
  // Moment où la plus ancienne conversion des 24 h sort de la fenêtre (de la place se libère)
  const nextAt = left < CONVERT_DAY_MAX && rows.length ? rows[0].created_at + CONVERT_WINDOW_MS : null;
  return { left, nextAt };
}
function checkConvertRoom(userId, spent) {
  const { left, nextAt } = convertRoom(userId);
  if (spent <= left) return;
  const max = CONVERT_DAY_MAX.toLocaleString('fr-FR');
  if (left >= CONVERT_MIN) throw new HttpError(400, `Limite de ${max} CasinoCoins convertis par 24 h : tu peux encore en convertir ${left.toLocaleString('fr-FR')}`);
  const mins = nextAt ? Math.max(1, Math.ceil((nextAt - Date.now()) / 60_000)) : 0;
  const wait = mins >= 60 ? `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')}` : `${mins} min`;
  throw new HttpError(400, `Limite de ${max} CasinoCoins convertis par 24 h atteinte${nextAt ? ` : tu pourras reconvertir dans ${wait}` : ''}`);
}

function publicUser(u) {
  return {
    name: u.name,
    avatar: u.avatar,
    id: u.id,
    discordId: u.discord_id,
    tradesPending: q.pendingIn.get(u.id).n,
    goldPacks: u.gold_packs, pity: u.pity, pityMax: PITY_MAX, themeAvailable: u.theme_last !== dayKey(),
    pocketPacks: u.pocket_packs, ...(q.hasClaim.get(u.id, POCKET_GIFT_KEY, 'always') ? {} : { pocketGift: POCKET_GIFT }),
    setPacks: setPacksMap(u.id), setGift: setGiftFor(u.id),
    ...(ADMINS.has(u.discord_id) ? { isAdmin: true } : {}),
    coins: u.coins,
    pokepieces: u.pokepieces,
    nextDaily: Math.max(0, u.last_daily + DAILY_COOLDOWN_MS - Date.now()),
    nextDailyPoke: Math.max(0, u.last_daily_poke + DAILY_COOLDOWN_MS - Date.now()),
    ...freePacksOf(u),
    convertLeft: convertRoom(u.id).left, convertMax: CONVERT_DAY_MAX,
  };
}

// Deux dailies indépendants : 'casino' (CasinoCoins, sur Discord) et 'poke' (Poképièces, sur le site)
const DAILIES = {
  casino: { field: 'last_daily', set: q.setDaily, amount: DAILY_COINS, currency: 'cc' },
  poke: { field: 'last_daily_poke', set: q.setDailyPoke, amount: DAILY_POKE, currency: 'pp' },
};
function claimDaily(userId, kind = 'casino') {
  const d = DAILIES[kind];
  return tx(() => {
    const u = q.userById.get(userId);
    const wait = u[d.field] + DAILY_COOLDOWN_MS - Date.now();
    if (wait > 0) throw new HttpError(429, `Daily déjà pris. Reviens dans ${formatWait(wait)}.`);
    d.set.run(Date.now(), userId);
    changeCoins(userId, d.amount, `daily:${kind}`, d.currency);
    return q.userById.get(userId);
  });
}

function formatWait(ms) {
  const total = Math.ceil(ms / 60_000);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

// ---------- Temps réel (SSE) : les soldes se mettent à jour quand le bot change les coins ----------
const listeners = new Map(); // userId -> Set<res>
function notify(userId) {
  const set = listeners.get(userId);
  if (!set) return;
  const u = q.userById.get(userId);
  const p = publicUser(u);
  // Avec Lecaz, les CasinoCoins ne sont pas ici : le navigateur les relit via /api/me
  const data = `data: ${JSON.stringify({ ...(LECAZ ? {} : { coins: p.coins }), pokepieces: p.pokepieces, nextDailyPoke: p.nextDailyPoke, freePacks: p.freePacks, nextFreeIn: p.nextFreeIn, freeMax: p.freeMax, tradesPending: p.tradesPending })}\n\n`;
  for (const res of set) res.write(data);
}

// ---------- CasinoCoins chez Lecaz (le bot casino) ----------
async function lecaz(method, pathAndQuery, body) {
  let r;
  try {
    r = await fetch(LECAZ_URL + pathAndQuery, {
      method,
      headers: { authorization: `Bearer ${LECAZ_SECRET}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new HttpError(503, 'Le casino Lecaz ne répond pas, réessaie dans un instant.');
  }
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 120) }; }
  if (!r.ok) {
    if (r.status === 401) {
      console.error('Lecaz : clé refusée (LECAZ_SECRET différent de HOLOCLUB_SECRET ?)');
      throw new HttpError(503, 'Le lien avec le casino est mal configuré.');
    }
    throw new HttpError(r.status >= 500 ? 503 : r.status, data.error || 'Erreur du casino');
  }
  return data;
}

// Solde de CasinoCoins d'un joueur : chez Lecaz si branché, sinon dans la base du site
async function casinoCoins(u) {
  if (!LECAZ) return u.coins;
  try { return (await lecaz('GET', `/holoclub/balance?discordId=${encodeURIComponent(u.discord_id)}`)).coins; }
  catch { return null; } // casino injoignable : le site reste utilisable pour les boosters
}

async function meOut(u) {
  return { ...publicUser(u), coins: await casinoCoins(u), casino: LECAZ ? 'lecaz' : 'local' };
}

// ---------- Annonce Discord des grosses cartes ----------
function announce(user, cards) {
  if (!WEBHOOK_URL) return;
  const big = cards.filter(c => c.tier === 'X');
  if (!big.length) return;
  const embeds = big.slice(0, 3).map(c => ({
    title: `✨ ${c.name}`,
    description: `**${user.name}** vient de tirer une carte **${TIER_LABEL.X}** (${SET.get(c.setId).name}) !`,
    color: 0xf5c542,
    image: c.image ? { url: `${c.image}/high.webp` } : undefined,
    url: PUBLIC_URL,
  }));
  fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'HoloClub', embeds }),
  }).catch(e => console.warn('Webhook Discord :', e.message));
}

// ---------- Annonces du bot HoloClub (god packs, chasse) ----------
function discordPost(payload) {
  if (!DISCORD_TOKEN || !/^\d{5,25}$/.test(ANNOUNCE_CHANNEL)) {
    console.log('Annonce Discord (salon non réglé, pas envoyée) :', payload.content);
    return;
  }
  fetch(`https://discord.com/api/v10/channels/${ANNOUNCE_CHANNEL}/messages`, {
    method: 'POST',
    headers: { authorization: `Bot ${DISCORD_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }).then(r => { if (!r.ok) r.text().then(t => console.warn('Annonce Discord refusée :', r.status, t.slice(0, 200))); })
    .catch(e => console.warn('Annonce Discord :', e.message));
}

const RANK = ['RGB', 'HR', 'SIR', 'SH', 'IR', 'UR', 'PIKA', 'H1', 'RH', 'R', 'U', 'C'];
function announceSpecial(user, packs, setName) {
  for (const p of packs) {
    if (!p.length || !p.every(c => c.god)) continue;
    const best = [...p].sort((a, b) => RANK.indexOf(a.cls) - RANK.indexOf(b.cls)).slice(0, 4);
    const name = setName || p[0].setName;
    discordPost({
      content: `🌟 **GOD PACK !** **${user.name}** vient d'ouvrir un god pack **${name}** sur HoloClub ! (1 booster sur ${GOD_PACK_ONE_IN.toLocaleString('fr-FR')})`,
      // Plusieurs embeds avec le même lien = une galerie de 4 images dans un seul message
      embeds: best.map((c, i) => ({
        url: SHARE_URL,
        ...(i === 0 ? { title: `🌟 God pack de ${user.name}`, color: 0xffd700,
          description: p.map(c => `• **${c.name}** · ${c.classLabel}`).join('\n') } : {}),
        image: { url: `${c.image}/high.webp` },
      })),
      allowed_mentions: { parse: [] }, // aucune mention (pas de @everyone)
    });
  }
  const found = packs.flat().find(c => c.hunt);
  if (found) {
    discordPost({
      content: `🎯 **${user.name}** a trouvé la carte de la chasse de la semaine : **${found.name}** (${found.setName}) ! +${HUNT_REWARD.pp.toLocaleString('fr-FR')} Poképièces et ${HUNT_REWARD.gold} booster doré.`,
      embeds: [{ title: `🎯 ${found.name}`, url: SHARE_URL, color: 0xff6b6b, image: { url: `${found.image}/high.webp` } }],
      allowed_mentions: { parse: [] },
    });
  }
}


// ---------- Messages privés Discord (échanges, enchères) ----------
// Envoyés par le bot HoloClub. Le joueur peut les couper dans « Personnaliser mon profil » (profile.dm = false).
const dmChannels = new Map(); // discordId -> salon de MP
function wantsDm(u) {
  try { return (JSON.parse(u.profile || '{}') || {}).dm !== false; } catch { return true; }
}
async function dmUser(userOrId, content, embed) {
  const u = typeof userOrId === 'object' ? userOrId : q.userById.get(userOrId);
  if (!u || !wantsDm(u) || !/^\d{5,25}$/.test(u.discord_id)) return;
  if (!DISCORD_TOKEN) { console.log(`MP Discord (pas de DISCORD_TOKEN, pas envoyé) à ${u.name} :`, content); return; }
  const headers = { authorization: `Bot ${DISCORD_TOKEN}`, 'content-type': 'application/json' };
  try {
    let ch = dmChannels.get(u.discord_id);
    if (!ch) {
      const r = await fetch('https://discord.com/api/v10/users/@me/channels', {
        method: 'POST', headers, body: JSON.stringify({ recipient_id: u.discord_id }), signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return;
      ch = (await r.json()).id;
      dmChannels.set(u.discord_id, ch);
    }
    const r = await fetch(`https://discord.com/api/v10/channels/${ch}/messages`, {
      method: 'POST', headers, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ content, ...(embed ? { embeds: [embed] } : {}), allowed_mentions: { parse: [] } }),
    });
    // 403 : le joueur a fermé ses MP (ou n'est plus sur le serveur), rien à faire
    if (!r.ok && r.status !== 403) console.warn('MP Discord refusé :', r.status);
  } catch (e) { console.warn('MP Discord :', e.message); }
}
const cardEmbed = (c, title, color = 0x8b5cf6) => (c ? { title, url: SHARE_URL, color, ...(c.image ? { thumbnail: { url: `${c.image}/low.webp` } } : {}) } : undefined);
function tradeSummary(t) {
  const n = list => JSON.parse(list).reduce((k, [, x]) => k + x, 0);
  const side = (list, pp) => [n(list) ? `${n(list)} carte${n(list) > 1 ? 's' : ''}` : '', pp ? `${pp.toLocaleString('fr-FR')} Poképièces` : ''].filter(Boolean).join(' + ') || 'rien';
  return `${side(t.give, t.give_pp)} contre ${side(t.want, t.want_pp)}`;
}

// ---------- Événements temporaires ----------
const eventCache = { at: 0, list: [] };
function activeEvents(now = Date.now()) {
  if (now - eventCache.at > 5000) { eventCache.list = q.eventsActive.all(now, now); eventCache.at = now; }
  return eventCache.list.filter(e => e.starts_at <= now && e.ends_at > now);
}
const eventFor = (kind, setId) => activeEvents().find(e => e.kind === kind && (!e.set_id || e.set_id === setId));
// Prix d'un booster payé : -30 % pendant une promo (jamais sur le booster Mystère)
function packPrice(set) {
  return set.id !== MYSTERY.id && eventFor('promo', set.id) ? Math.max(1, Math.round(set.pack.price * EVENT_PROMO)) : set.pack.price;
}
function eventOut(e) {
  const k = EVENT_KINDS[e.kind] || {};
  return { id: e.id, kind: e.kind, label: k.label || e.kind, emoji: k.emoji || '🎉', desc: k.desc || '', setId: e.set_id || null,
    setName: (e.set_id && SET.get(e.set_id)?.name) || null, startsAt: e.starts_at, endsAt: e.ends_at, endsIn: e.ends_at - Date.now() };
}
const parisDate = t => new Date(t).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// ---------- Paliers de complétion des extensions ----------
function setProgress(userId) {
  const owned = new Set(q.ownedAll.all(userId).map(r => r.card_id));
  const done = new Set(q.claimed.all(userId, 'always').map(r => r.key));
  return catalog.sets.map(s => {
    const total = s.cards.length;
    let n = 0;
    for (const c of s.cards) if (owned.has(c.id)) n++;
    const milestones = SET_MILESTONES.map(m => {
      const need = Math.ceil(total * m.pct / 100), key = `set:${s.id}:${m.pct}`, claimed = done.has(key);
      return { pct: m.pct, label: m.label, need, key, reward: setMilestoneReward(m, total), claimed, ready: !claimed && n >= need };
    });
    return { set: s, owned: n, total, milestones };
  });
}

// ---------- Classements (recalculés au plus une fois par minute) ----------
function weekHits(weekKey) {
  const per = new Map();
  for (const r of q.pullsSince.all(parisMidnight(weekKey), parisMidnight(addDays(weekKey, 7)))) {
    const c = CARD.get(r.card_id);
    if (!c) continue;
    const e = per.get(r.user_id) || { n: 0, best: null };
    e.n++;
    if (!e.best || RANK.indexOf(c.cls) < RANK.indexOf(e.best.cls)) e.best = c;
    per.set(r.user_id, e);
  }
  return [...per].sort((a, b) => b[1].n - a[1].n || RANK.indexOf(a[1].best.cls) - RANK.indexOf(b[1].best.cls));
}
let boardCache = { at: 0, data: null };
function boards() {
  if (boardCache.data && Date.now() - boardCache.at < 60_000) return boardCache.data;
  const users = new Map(q.allUsers.all().map(u => [u.id, u]));
  const who = id => { const u = users.get(id); return u && { id: u.id, name: u.name, avatar: u.avatar }; };
  const value = new Map(), perSet = new Map();
  for (const r of q.ownedEvery.all()) {
    const c = CARD.get(r.card_id);
    if (!c) continue;
    value.set(r.user_id, (value.get(r.user_id) || 0) + r.qty * (c.sell || 0));
    let m = perSet.get(r.user_id);
    if (!m) perSet.set(r.user_id, m = new Map());
    m.set(c.setId, (m.get(c.setId) || 0) + 1);
  }
  const sets = [...perSet].map(([id, m]) => {
    let done = 0, best = 0, bestSet = null;
    for (const [sid, n] of m) {
      const t = SET.get(sid).cards.length;
      if (n >= t) done++;
      if (n / t > best) { best = n / t; bestSet = SET.get(sid).name; }
    }
    return { ...who(id), done, best, bestSet };
  }).filter(r => r.id).sort((a, b) => b.done - a.done || b.best - a.best).slice(0, 10);
  const trophies = new Map();
  for (const r of q.huntsByUser.all()) trophies.set(r.id, { hunts: r.n, gods: 0 });
  for (const r of q.godByUser.all()) trophies.set(r.id, { hunts: trophies.get(r.id)?.hunts || 0, gods: r.n });
  const data = {
    value: [...value].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, v]) => ({ ...who(id), value: v })).filter(r => r.id),
    sets,
    week: weekHits(weekStartKey()).slice(0, 10).map(([id, e]) => ({ ...who(id), hits: e.n, best: cardOut(e.best) })).filter(r => r.id),
    trophies: [...trophies].map(([id, t]) => ({ ...who(id), ...t })).filter(r => r.id)
      .sort((a, b) => (b.hunts + b.gods) - (a.hunts + a.gods) || b.gods - a.gods).slice(0, 10),
  };
  boardCache = { at: Date.now(), data };
  return data;
}

// Podium de la semaine passée, annoncé le lundi par le bot (une seule fois par semaine, sans mention)
function announcePodium() {
  const last = addDays(weekStartKey(), -7), key = `podium:${last}`;
  if (q.announced.get(key)) return;
  q.insertAnnounce.run(key, Date.now());
  const top = weekHits(last).slice(0, 3).map(([id, e]) => ({ u: q.userById.get(id), ...e })).filter(r => r.u);
  if (!top.length) return;
  const medals = ['🥇', '🥈', '🥉'];
  discordPost({
    content: `🏆 **Podium de la semaine sur HoloClub** (cartes ultra rares ou mieux tirées)\n${top.map((r, i) =>
      `${medals[i]} **${r.u.name}** : ${r.n} grosse${r.n > 1 ? 's' : ''} carte${r.n > 1 ? 's' : ''} · la plus belle : ${r.best.name}`).join('\n')}`,
    embeds: [{ title: `🥇 ${top[0].best.name} · ${top[0].u.name}`, url: SHARE_URL, color: 0xffd700, image: { url: `${top[0].best.image}/high.webp` } }],
    allowed_mentions: { parse: [] },
  });
}

// ---------- Enchères ----------
const minBid = a => (a.top_bid ? a.top_bid + Math.max(1, Math.ceil(a.top_bid * AUCTION.stepPct / 100)) : a.start_price);
function auctionOut(a, meId) {
  const c = CARD.get(a.card_id), seller = q.userById.get(a.seller_id), top = a.top_bidder ? q.userById.get(a.top_bidder) : null;
  const person = u => u && { id: u.id, name: u.name, avatar: u.avatar };
  return {
    id: a.id, status: a.status, card: c ? cardOut(c) : { id: a.card_id, name: a.card_id }, startPrice: a.start_price, topBid: a.top_bid,
    bids: a.bids, minBid: minBid(a), endsAt: a.ends_at, endsIn: a.ends_at - Date.now(), closedAt: a.closed_at, createdAt: a.created_at,
    seller: person(seller), top: person(top), mine: a.seller_id === meId, leading: !!meId && a.top_bidder === meId,
  };
}
function settleAuction(id) {
  const r = tx(() => {
    const a = q.auctionById.get(id);
    if (!a || a.status !== 'open' || a.ends_at > Date.now()) return null;
    if (q.auctionClose.run(a.top_bidder ? 'sold' : 'unsold', Date.now(), a.id).changes !== 1) return null;
    if (!a.top_bidder) { giveCard(a.seller_id, a.card_id, 1); return { a }; }
    giveCard(a.top_bidder, a.card_id, 1);
    const fee = Math.floor(a.top_bid * AUCTION.feePct / 100);
    changeCoins(a.seller_id, a.top_bid - fee, `enchere:${a.id}:vente`, 'pp');
    return { a, fee };
  });
  if (!r) return;
  const { a, fee } = r, c = CARD.get(a.card_id), name = c?.name || a.card_id;
  notify(a.seller_id);
  if (a.top_bidder) {
    notify(a.top_bidder);
    const winner = q.userById.get(a.top_bidder);
    dmUser(a.top_bidder, `🔨 Tu as gagné l'enchère : **${name}** est dans ton classeur HoloClub (${a.top_bid.toLocaleString('fr-FR')} Poképièces).`, cardEmbed(c, `🔨 ${name}`, 0x22b455));
    dmUser(a.seller_id, `🔨 **${name}** vendue à **${winner?.name}** pour ${a.top_bid.toLocaleString('fr-FR')} Poképièces (tu reçois ${(a.top_bid - fee).toLocaleString('fr-FR')} après ${AUCTION.feePct} % de frais).`, cardEmbed(c, `🔨 ${name}`, 0x22b455));
  } else {
    dmUser(a.seller_id, `🔨 Personne n'a enchéri sur **${name}** : la carte est revenue dans ton classeur HoloClub.`);
  }
}
function settleDueAuctions() {
  for (const { id } of q.auctionsDue.all(Date.now())) {
    try { settleAuction(id); } catch (e) { console.warn(`Enchère ${id} :`, e.message); }
  }
}
setInterval(settleDueAuctions, 20_000).unref();

// ---------- HTTP ----------
function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  let out = isJson ? JSON.stringify(body) : body;
  // Les grosses réponses (catalogue complet…) sont compressées si le navigateur l'accepte
  const gzip = out.length > 4096 && /\bgzip\b/.test(res.req?.headers['accept-encoding'] || '');
  if (gzip) out = zlib.gzipSync(out);
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...(gzip ? { 'content-encoding': 'gzip', vary: 'Accept-Encoding' } : {}),
    ...headers,
  });
  res.end(out);
}

function redirect(res, location, headers = {}) {
  res.writeHead(302, { location, ...headers });
  res.end();
}

async function readJson(req) {
  if (!(req.headers['content-type'] || '').includes('application/json')) {
    throw new HttpError(415, 'JSON attendu');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 10_000) throw new HttpError(413, 'Requête trop grosse');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); }
  catch { throw new HttpError(400, 'JSON invalide'); }
}

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE_COOKIE ? '; Secure' : ''}`;
}

function currentUser(req) {
  const token = cookies(req).sid;
  if (!token) return null;
  const s = q.session.get(token, Date.now());
  return s ? q.userById.get(s.user_id) : null;
}

// ---------- Jours et semaines, heure de Paris ----------
const dayFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' });
const hourFmt = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' });
const dayKey = (t = Date.now()) => dayFmt.format(t);
const addDays = (key, n) => new Date(Date.parse(`${key}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function parisMidnight(key) {
  for (const off of ['+01:00', '+02:00']) { const t = Date.parse(`${key}T00:00:00${off}`); if (hourFmt.format(t).startsWith('00') && dayKey(t) === key) return t; }
  return Date.parse(`${key}T00:00:00+01:00`);
}
const weekStartKey = (key = dayKey()) => addDays(key, -((new Date(`${key}T12:00:00Z`).getUTCDay() + 6) % 7));

// Booster du jour : un Pokémon différent chaque jour (même pour tout le monde)
function themeOfDay(key = dayKey()) {
  const n = Math.floor(Date.parse(`${key}T12:00:00Z`) / 86_400_000);
  return THEMES[(n * 7919) % THEMES.length];
}

// ---------- Récompenses ----------
function grant(userId, reward, reason) {
  if (reward.pp) changeCoins(userId, reward.pp, reason, 'pp');
  if (reward.free) {
    const fp = freePacksOf(q.userById.get(userId));
    const count = Math.min(999, fp.freePacks + reward.free);
    q.setFreePacks.run(count, count >= FREE_PACK_MAX ? Date.now() : fp.freeAt, userId);
  }
  if (reward.gold) q.addGold.run(reward.gold, userId, reward.gold);
}

// Tire un booster en remplaçant la dernière carte (booster doré, pity). seen : voir pickCard (pas deux fois la même holo)
function pickFrom(pools, order, seen = null) {
  const k = order.find(c => pools[c]?.length);
  return pickCard(pools[k], seen);
}
function pickWeighted(pools, weights, fallback, seen = null) {
  const odds = slotOdds(weights, pools);
  const k0 = Object.keys(odds)[0];
  if (!Object.keys(weights).includes(k0)) return pickFrom(pools, fallback, seen); // aucune classe voulue dans l'extension
  let r = crypto.randomInt(1_000_000) / 1_000_000;
  for (const [k, p] of Object.entries(odds)) { if (r < p) return pickCard(pools[k], seen); r -= p; }
  return pickFrom(pools, fallback, seen);
}

// Carte d'un god pack : poids simples, sans taux fixe (sinon une hyper rare resterait à 1/400)
function pickGod(pools, weights, seen = null) {
  const odds = slotOdds(weights, pools, {});
  if (!Object.keys(odds).every(k => k in weights)) return pickFrom(pools, GOD_FALLBACK, seen);
  let r = crypto.randomInt(1_000_000) / 1_000_000;
  for (const [k, p] of Object.entries(odds)) { if (r < p) return pickCard(pools[k], seen); r -= p; }
  return pickFrom(pools, GOD_FALLBACK, seen);
}

// ---------- Chasse de la semaine ----------
// Une ultra rare / illustration rare / chromatique tirée au sort chaque lundi (heure de Paris).
function currentHunt() {
  const week = weekStartKey();
  let h = q.huntGet.get(week);
  // Carte retirée du jeu (ex. les énergies) et pas encore trouvée : on tire une nouvelle chasse
  if (h && !h.winner_id && !CARD.has(h.card_id)) { q.huntDelete.run(week); h = null; }
  if (h) return h;
  const pool = [...CARD.values()].filter(c => HUNT_CLASSES.includes(c.cls) && !c.noImage && c.odds >= HUNT_ODDS[0] && c.odds <= HUNT_ODDS[1]);
  if (!pool.length) return null;
  const c = pool[crypto.randomInt(pool.length)];
  if (q.huntInsert.run(week, c.id, Date.now()).changes === 1) {
    const set = SET.get(c.setId);
    discordPost({
      content: `🎯 **Nouvelle chasse de la semaine !** La première personne qui tire **${c.name}** (${set.name}) sur HoloClub gagne **${HUNT_REWARD.pp.toLocaleString('fr-FR')} Poképièces** et **${HUNT_REWARD.gold} booster doré** !`,
      embeds: [{ title: `🎯 ${c.name} · ${set.name}`, url: SHARE_URL, color: 0xff6b6b, image: { url: `${c.image}/high.webp` },
        footer: { text: `Environ 1 booster sur ${Math.round(1 / c.odds).toLocaleString('fr-FR')} · jusqu'à dimanche minuit` } }],
      allowed_mentions: { parse: [] },
    });
  }
  return q.huntGet.get(week);
}
// Appelé dans la transaction du tirage : la prime ne part qu'une fois (UPDATE ... WHERE winner_id IS NULL)
function winHunt(userId, hunt, c) {
  if (!hunt || hunt.winner_id || c.id !== hunt.card_id) return false;
  if (q.huntWin.run(userId, Date.now(), hunt.week).changes !== 1) return false;
  grant(userId, HUNT_REWARD, `chasse:${hunt.week}`);
  hunt.winner_id = userId;
  return true;
}
setInterval(() => {
  try { currentHunt(); } catch (e) { console.warn('Chasse :', e.message); }
  try { announcePodium(); } catch (e) { console.warn('Podium :', e.message); }
}, 10 * 60_000).unref();
// Premier démarrage avec le podium : on ne rattrape pas la semaine déjà passée (première annonce lundi prochain)
if (!db.prepare("SELECT 1 FROM announces WHERE key LIKE 'podium:%'").get()) q.insertAnnounce.run(`podium:${addDays(weekStartKey(), -7)}`, Date.now());

// ---------- Indice de chance (calcul incrémental depuis le journal des ouvertures) ----------
const luckCache = new Map();
function luckOf(userId) {
  const e = luckCache.get(userId) || { last: 0, packs: 0, x: 0, xExp: 0, top: 0, topExp: 0 };
  for (const o of q.opensAfter.all(userId, e.last)) {
    e.last = o.id;
    const ex = EXPECT.get(o.set_id);
    if (!ex || !o.cards || (!o.free_used && !o.paid_pp)) continue; // booster doré, du jour, anciens sans détail
    let ids;
    try { ids = JSON.parse(o.cards).flat(); } catch { continue; }
    e.packs += o.count; e.xExp += ex.x * o.count; e.topExp += ex.top * o.count;
    for (const id of ids) {
      const c = CARD.get(id);
      if (!c) continue;
      if (c.tier === 'X') e.x++;
      if (LUCK_TOP.has(c.cls)) e.top++;
    }
  }
  luckCache.set(userId, e);
  return { packs: e.packs, ultra: e.x, ultraExpected: e.xExp, top: e.top, topExpected: e.topExp, luck: e.xExp > 0 ? e.x / e.xExp : null };
}

// ---------- Missions et succès : progression calculée à partir de l'historique ----------
function periodStats(userId, since) {
  let packs = 0, holo = 0, ultra = 0;
  for (const o of q.opensSince.all(userId, since)) {
    packs += o.count;
    for (const id of o.cards ? JSON.parse(o.cards).flat() : []) {
      const t = CARD.get(id)?.tier;
      if (t === 'H' || t === 'X') holo++;
      if (t === 'X') ultra++;
    }
  }
  return {
    packs, holo, ultra,
    trades: q.tradesDoneSince.get(since, userId, userId).n,
    social: q.wishSince.get(userId, since).n + q.tradesProposedSince.get(userId, since).n,
  };
}

function allTimeStats(userId) {
  const st = q.profileStats.get(userId, userId, userId, userId, userId);
  const pulled = new Set(q.pullsOf.all(userId).map(r => CARD.get(r.card_id)?.cls));
  const owned = new Set(q.ownedAll.all(userId).map(r => r.card_id));
  const sets = catalog.sets.filter(s => s.cards.every(c => owned.has(c.id))).length;
  return {
    packs: st.packs, distinct: st.distinct_cards, trades: st.trades, sets,
    ultra: pulled.size ? 1 : 0, sir: pulled.has('SIR') ? 1 : 0, hr: pulled.has('HR') ? 1 : 0, rgb: pulled.has('RGB') ? 1 : 0,
    showcase: showcaseOf(userId).length, wishlist: q.wishOf.all(userId).length,
  };
}

function streakState(u, today = dayKey()) {
  const canClaim = u.streak_last !== today;
  const continues = u.streak_last === addDays(today, -1);
  const next = canClaim ? (continues ? (u.streak_day % 7) + 1 : 1) : u.streak_day;
  return { day: canClaim && !continues ? 0 : u.streak_day, next, canClaim, rewards: STREAK_REWARDS };
}

function missionsOf(u) {
  const today = dayKey(), week = `W${weekStartKey(today)}`;
  const dStats = periodStats(u.id, parisMidnight(today));
  const wStats = periodStats(u.id, parisMidnight(weekStartKey(today)));
  const aStats = allTimeStats(u.id);
  const doneD = new Set(q.claimed.all(u.id, today).map(r => r.key));
  const doneW = new Set(q.claimed.all(u.id, week).map(r => r.key));
  const doneA = new Set(q.claimed.all(u.id, 'always').map(r => r.key));
  const list = (defs, stats, done) => defs.map(m => ({ ...m, progress: Math.min(stats[m.metric] || 0, m.goal), claimed: done.has(m.key) }));
  const daily = list(DAILY_MISSIONS, dStats, doneD), weekly = list(WEEKLY_MISSIONS, wStats, doneW);
  const bonus = (b, arr, done) => ({ ...b, ready: arr.every(m => m.claimed), claimed: done.has(b.key) });
  const nextDay = parisMidnight(addDays(today, 1)), nextWeek = parisMidnight(addDays(weekStartKey(today), 7));
  const out = {
    streak: streakState(u, today),
    daily, dailyBonus: bonus(DAILY_BONUS, daily, doneD), dailyResetIn: nextDay - Date.now(),
    weekly, weeklyBonus: bonus(WEEKLY_BONUS, weekly, doneW), weeklyResetIn: nextWeek - Date.now(),
    achievements: list(ACHIEVEMENTS, aStats, doneA),
  };
  const ready = m => !m.claimed && (m.goal ? m.progress >= m.goal : m.ready);
  out.claimable = [...daily, out.dailyBonus, ...weekly, out.weeklyBonus, ...out.achievements].filter(ready).length + (out.streak.canClaim ? 1 : 0);
  return out;
}

const OPEN_GAP_MS = 1000;
const lastOpenAt = new Map();

// ---------- Ouvertures : tirage + pity + ajout des cartes (à appeler dans une transaction) ----------
// lastSlot : poids de la dernière carte (booster doré) ; le pity force une hyper rare au PITY_MAX-ième booster
function drawAndGive(userId, set, count, lastSlot = null) {
  const pools = POOLS.get(set.id);
  const before = new Set(q.ownedAll.all(userId).map(r => r.card_id));
  let pity = q.userById.get(userId).pity;
  // Carte remplacée par le pity ou le booster doré : la dernière carte « rare » du booster,
  // pas une carte garantie à part (le Pikachu des 30 ans reste un Pikachu)
  let hit = set.pack.slots.findLastIndex(sl => Object.keys(sl).filter(k => sl[k] > 0).length > 1);
  if (hit < 0) hit = set.pack.slots.length - 1;
  const packs = [];
  const hunt = q.huntGet.get(weekStartKey()); // créée hors transaction (currentHunt) pour ne pas annoncer une chasse annulée
  const given = new Set(); // cartes holo ou mieux déjà sorties dans cette ouverture : pas deux fois la même (voir pickCard)
  const holoEvent = Boolean(eventFor('holo', set.id));
  for (let i = 0; i < count; i++) {
    // God pack : toutes les cartes sont des holos ou mieux (jamais dans un booster doré)
    const god = !lastSlot && crypto.randomInt(GOD_PACK_ONE_IN) === 0;
    let seen = new Set(given);
    let cards = god // dans l'ordre : le hit sort en dernier
      ? set.pack.slots.map((_, j, all) => pickGod(pools, j === all.length - 1 ? GOD_LAST_SLOT : GOD_SLOT, seen))
      : drawPack(set.pack, pools, seen);
    if (god) q.insertGod.run(userId, set.id, Date.now());
    // Carte remplacée (booster doré, pity) : on retire du compte la carte qui ne sera pas donnée
    const replaceHit = draw => { seen = new Set([...given, ...cards.filter((_, j) => j !== hit).map(c => c.id)]); cards[hit] = draw(seen); };
    if (lastSlot) replaceHit(s => pickWeighted(pools, lastSlot, GOLD_FALLBACK, s));
    if (pity + 1 >= PITY_MAX && !cards.some(c => PITY_RESET.has(c.cls))) replaceHit(s => pickFrom(pools, PITY_CLASSES, s));
    // Événement « Week-end holo » : une holo en plus, juste avant la dernière carte (pas dans un god pack ni un doré)
    let bonusAt = -1;
    if (!god && !lastSlot && holoEvent && crypto.randomInt(EVENT_HOLO_ONE_IN) === 0) {
      const extra = pickWeighted(pools, EVENT_HOLO_SLOT, EVENT_HOLO_FALLBACK, new Set([...given, ...cards.map(c => c.id)]));
      bonusAt = cards.length - 1;
      cards.splice(bonusAt, 0, extra);
    }
    for (const c of cards) if (NO_REPEAT_TIERS.has(CLASS_TIER[c.cls])) given.add(c.id);
    pity = cards.some(c => PITY_RESET.has(c.cls)) || pity + 1 >= PITY_MAX ? 0 : pity + 1;
    const out = [];
    for (const [j, c] of cards.entries()) {
      q.addCard.run(userId, c.id);
      if (c.tier === 'X') q.insertPull.run(userId, c.id, Date.now());
      const found = winHunt(userId, hunt, c);
      out.push(cardOut(c, { isNew: !before.has(c.id), ...(god ? { god: true } : {}), ...(found ? { hunt: true } : {}), ...(j === bonusAt ? { bonus: true } : {}) }));
      before.add(c.id);
    }
    packs.push(out);
  }
  q.setPity.run(pity, userId);
  return packs;
}

function finishOpen(u, res, result, setName = '') {
  notify(u.id);
  announce(u, result.packs.flat());
  announceSpecial(u, result.packs, setName);
  send(res, 200, result);
}

// Booster doré : 1 booster de l'extension choisie, dernière carte Ultra rare ou mieux
function openGold(u, set, res) {
  const result = tx(() => {
    if (q.addGold.run(-1, u.id, -1).changes !== 1) throw new HttpError(400, 'Tu n\'as pas de booster doré');
    const packs = drawAndGive(u.id, set, 1, GOLD_LAST_SLOT);
    q.insertOpen.run(u.id, set.id, 1, 0, 0, JSON.stringify(packs.map(p => p.map(c => c.id))), Date.now());
    const after = q.userById.get(u.id);
    return { packs, cards: packs[0], gold: true, pokepieces: after.pokepieces, ...freePacksOf(after), ...publicUser(after) };
  });
  finishOpen(u, res, result);
}

// Booster du jour : 5 cartes d'un seul Pokémon, toutes extensions, gratuit une fois par jour
function openTheme(u, res) {
  const t = themeOfDay(), today = dayKey();
  const result = tx(() => {
    if (q.userById.get(u.id).theme_last === today) throw new HttpError(400, 'Tu as déjà ouvert le booster du jour, reviens demain !');
    q.setThemeLast.run(today, u.id);
    const before = new Set(q.ownedAll.all(u.id).map(r => r.card_id));
    const seen = new Set(); // pas deux fois la même holo dans le booster du jour
    const cards = t.slots.map(slot => pickWeighted(t.pools, slot, ['RH', 'H1', 'UR', 'IR', 'R', 'U', 'C', 'PIKA', 'SIR', 'HR', 'SH'], seen));
    const hunt = q.huntGet.get(weekStartKey());
    const out = cards.map(c => {
      q.addCard.run(u.id, c.id);
      if (c.tier === 'X') q.insertPull.run(u.id, c.id, Date.now());
      const o = cardOut(c, { isNew: !before.has(c.id), ...(winHunt(u.id, hunt, c) ? { hunt: true } : {}) });
      before.add(c.id);
      return o;
    });
    q.insertOpen.run(u.id, `theme:${t.name}`, 1, 1, 0, JSON.stringify([out.map(c => c.id)]), Date.now());
    const after = q.userById.get(u.id);
    return { packs: [out], cards: out, theme: t.name, pokepieces: after.pokepieces, ...freePacksOf(after), ...publicUser(after) };
  });
  finishOpen(u, res, result, `Booster du jour ${t.name}`);
}

// Collection de quelqu'un d'autre (?user=id) en lecture seule, sinon la sienne
function targetUser(req, url) {
  const me = requireUser(req);
  const id = url.searchParams.get('user');
  if (!id || Number(id) === me.id) return me;
  const u = q.userById.get(Number(id));
  if (!u) throw new HttpError(404, 'Joueur introuvable');
  return u;
}

// Personnalisation du profil (choix dans des listes fixes, sauf la bio)
const PROFILE_COLORS = ['violet', 'bleu', 'cyan', 'vert', 'jaune', 'orange', 'rouge', 'rose', 'or', 'argent'];
const PROFILE_BANNERS = ['aucune', 'holo', 'nuit', 'feu', 'ocean', 'foret', 'aurore', 'galaxie', 'or'];
const PROFILE_TYPES = ['', 'Plante', 'Feu', 'Eau', 'Électrik', 'Psy', 'Combat', 'Ténèbres', 'Acier', 'Fée', 'Dragon',
  'Normal', 'Glace', 'Poison', 'Sol', 'Vol', 'Insecte', 'Roche', 'Spectre'];
const BADGE_COLOR = /^#[0-9a-f]{6}$/i;
function profileOf(u) {
  let p = {};
  try { p = JSON.parse(u.profile || '{}') || {}; } catch {}
  const fav = p.fav && CARD.get(p.fav) && (q.ownedOne.get(u.id, p.fav)?.qty || 0) > 0 ? cardOut(CARD.get(p.fav)) : null;
  return {
    bio: typeof p.bio === 'string' ? p.bio : '',
    color: PROFILE_COLORS.includes(p.color) ? p.color : 'violet',
    banner: PROFILE_BANNERS.includes(p.banner) ? p.banner : 'aucune',
    type: PROFILE_TYPES.includes(p.type) ? p.type : '',
    fav,
  };
}
function saveProfile(u, patch) {
  let p = {};
  try { p = JSON.parse(u.profile || '{}') || {}; } catch {}
  q.setProfile.run(JSON.stringify({ ...p, ...patch }), u.id);
}

// Vitrine : jusqu'à 6 cartes possédées, dans l'ordre choisi. Une carte qui n'est plus possédée disparaît.
const SHOWCASE_MAX = 6;
function showcaseOf(userId) {
  return q.showcaseOf.all(userId)
    .filter(r => (q.ownedOne.get(userId, r.card_id)?.qty || 0) > 0 && CARD.get(r.card_id))
    .map(r => cardOut(CARD.get(r.card_id)));
}

// Retire n exemplaires d'une carte (la ligne disparaît à 0). Refuse si la quantité manque.
function takeCard(userId, cardId, n) {
  if (q.lockOne.get(userId, cardId)) throw new HttpError(409, `${CARD.get(cardId)?.name || 'Une carte'} est verrouillée 🔒 : l'échange ne peut pas se faire`);
  const have = q.ownedOne.get(userId, cardId)?.qty || 0;
  if (have < n) throw new HttpError(409, 'Une des cartes de l\'échange n\'est plus disponible');
  if (have === n) { q.removeOwned.run(userId, cardId); q.showcaseDel.run(userId, cardId); }
  else q.setQty.run(have - n, userId, cardId);
}
function giveCard(userId, cardId, n) { for (let i = 0; i < n; i++) q.addCard.run(userId, cardId); }

// Liste [[id, qty]] validée à partir de ce qu'envoie le navigateur (ids répétés = plusieurs exemplaires)
function cardList(ids) {
  if (!Array.isArray(ids) || ids.length > 20) throw new HttpError(400, '20 cartes maximum de chaque côté');
  const m = new Map();
  for (const id of ids) {
    if (typeof id !== 'string' || !CARD.has(id)) throw new HttpError(400, 'Carte inconnue');
    m.set(id, (m.get(id) || 0) + 1);
  }
  return [...m];
}

function tradeOut(t, meId) {
  const side = list => JSON.parse(list).map(([id, n]) => ({ ...cardOut(CARD.get(id) || { id, name: id, setId: '' }), n }));
  return {
    id: t.id, status: t.status, mine: t.from_user === meId, message: t.message, createdAt: t.created_at, updatedAt: t.updated_at,
    from: { id: t.from_user, name: t.from_name, avatar: t.from_avatar }, to: { id: t.to_user, name: t.to_name, avatar: t.to_avatar },
    give: side(t.give), want: side(t.want), givePP: t.give_pp, wantPP: t.want_pp,
  };
}

function requireAdmin(req) {
  const u = requireUser(req);
  if (!ADMINS.has(u.discord_id)) throw new HttpError(403, 'Réservé aux admins');
  return u;
}

function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new HttpError(401, 'Connecte-toi avec Discord');
  return u;
}

function startSession(res, user, to = '/') {
  const token = crypto.randomBytes(32).toString('base64url');
  q.insertSession.run(token, user.id, Date.now() + SESSION_DAYS * 86_400_000);
  redirect(res, to, { 'set-cookie': cookie('sid', token, SESSION_DAYS * 86_400) });
}

function requireBot(req) {
  if (!BOT_SECRET || BOT_SECRET.length < 24) throw new HttpError(503, 'API bot désactivée');
  const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, ''));
  const expected = Buffer.from(BOT_SECRET);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new HttpError(401, 'Clé du bot invalide');
  }
}

function cardOut(c, extra = {}) {
  const set = SET.get(c.setId);
  return {
    id: c.id, name: c.name, image: c.image, number: c.number, tier: c.tier, rarity: c.rarity, setId: c.setId,
    cls: c.cls, classLabel: classLabel(c.cls, set?.serie), odds: c.odds,
    classOdds: set?.rates.find(r => r.cls === c.cls)?.chance || 0, setName: set?.name, lang: c.lang, price: PRICES[c.id] || 0, ...extra,
  };
}

function botUser(discordId) {
  if (!/^\d{5,25}$/.test(String(discordId))) throw new HttpError(400, 'discordId invalide');
  const u = q.userByDiscord.get(String(discordId));
  if (!u) throw new HttpError(404, 'Compte introuvable');
  return u;
}

// Comme botUser, mais crée le compte au premier passage sur le casino (pas besoin d'aller sur le site).
// Le bot envoie le pseudo et l'avatar Discord du joueur.
function botAccount(body) {
  const discordId = String(body.discordId);
  if (!/^\d{5,25}$/.test(discordId)) throw new HttpError(400, 'discordId invalide');
  const existing = q.userByDiscord.get(discordId);
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 32) : existing?.name || 'Joueur';
  const avatar = typeof body.avatar === 'string' && /^https:\/\/cdn\.discordapp\.com\/[\w./?=&-]{1,200}$/.test(body.avatar)
    ? body.avatar : existing?.avatar ?? null;
  return findOrCreateUser({ discordId, name, avatar });
}

function amountOf(body) {
  const n = Number(body.amount);
  if (!Number.isInteger(n) || n <= 0 || n > 10_000_000) throw new HttpError(400, 'Montant invalide');
  return n;
}

const oauthStates = new Map(); // state -> expiration

// ---------------------------------------------------------------------------
// Mini-jeux (gratuits) : de petites récompenses en Poképièces, plafonnées par jour.
// Tout se décide ici : le navigateur ne reçoit jamais la réponse avant d'avoir joué.
// Parties en mémoire (perdues au redémarrage, sans conséquence).
// ---------------------------------------------------------------------------
const MINI = {
  dayMax: 300,                 // Poképièces gagnées au plus par jour avec les mini-jeux
  quiz: 8,                     // par bonne réponse à « Quelle est cette carte ? »
  duel: 4,                     // par bonne réponse à « La plus chère »
  duelStreakBonus: { 5: 10, 10: 25, 20: 60 }, // bonus de série
  memoryPairs: 8,
  memoryReward: moves => Math.max(10, 70 - 4 * Math.max(0, moves - 8)), // 8 coups = parfait
};
// Prix Cardmarket des cartes (data/prix.json), rafraîchis en arrière-plan chaque nuit à partir de 3 h
// (TCGdex publie les siens vers 1 h). Un prix non reçu garde sa valeur de la veille.
const PRICES_FILE = path.join(ROOT, 'data', 'prix.json');
let { prices: PRICES = {}, updatedAt: pricesAt = 0 } = loadPrices(PRICES_FILE) || {};
pricesAt = Date.parse(pricesAt) || 0;
let pricesBusy = false;
async function refreshPrices() {
  const today3h = parisMidnight(dayKey()) + 3 * 3600_000;
  const due = Date.now() >= today3h ? today3h : today3h - 86_400_000;
  if (pricesBusy || pricesAt >= due) return;
  pricesBusy = true;
  try {
    const cards = [...CARD.values()].map(c => ({ id: c.id, lang: c.lang, serie: SET.get(c.setId)?.serie }));
    const prices = await fetchPrices(cards, { limit: 4 });
    const n = Object.keys(prices).length;
    if (n > 1000) {
      PRICES = { ...PRICES, ...prices };
      savePrices(PRICES_FILE, PRICES);
      pricesAt = Date.now();
      console.log(`Prix Cardmarket mis à jour : ${n} cartes`);
    }
  } catch (e) { console.warn('Prix Cardmarket :', e.message); }
  pricesBusy = false;
}
setTimeout(refreshPrices, 60_000).unref();
setInterval(refreshPrices, 30 * 60_000).unref();
const euro = n => n.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

// ---------- La Bourse : 3 cartes choisies, gain selon l'évolution de leur prix en 3 jours ----------
// Gratuit et sans perte possible. Mesuré du 9 au 12/12/2026 : 3 cartes au hasard rapportent environ 100 Poképièces.
const BOURSE = {
  days: 3,
  minPrice: 2,      // en euros : en dessous, quelques centimes font des pourcentages énormes
  perPct: 40,       // Poképièces par % de hausse moyenne
  cardMaxPct: 50,   // une carte compte au plus pour +50 % ou -50 % (certains prix sautent de 1 000 %)
  allUpBonus: 100,  // si les 3 cartes montent
  max: 1500,        // gain maximum, bonus compris
};
db.exec(`
  CREATE TABLE IF NOT EXISTS bourse (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    cards TEXT NOT NULL,            -- [{ id, start, end? }] prix en euros
    status TEXT NOT NULL DEFAULT 'open',
    gain INTEGER,
    created_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bourse_open ON bourse(user_id) WHERE status = 'open';
`);
const qBourse = {
  insert: db.prepare('INSERT INTO bourse (user_id, cards, created_at, ends_at) VALUES (?, ?, ?, ?)'),
  open: db.prepare("SELECT * FROM bourse WHERE user_id = ? AND status = 'open'"),
  last: db.prepare("SELECT * FROM bourse WHERE user_id = ? AND status = 'done' ORDER BY closed_at DESC LIMIT 5"),
  due: db.prepare("SELECT id FROM bourse WHERE status = 'open' AND ends_at <= ?"),
  byId: db.prepare('SELECT * FROM bourse WHERE id = ?'),
  close: db.prepare("UPDATE bourse SET status = 'done', cards = ?, gain = ?, closed_at = ? WHERE id = ? AND status = 'open'"),
};
const bourseFresh = () => Date.now() - pricesAt < 36 * 3600_000; // pas de départ ni d'arrivée sur des prix périmés
// Évolution et gain d'un trio, avec les prix d'arrivée notés, ou ceux du jour s'il est en cours
function bourseResult(cards) {
  const rows = cards.map(c => {
    const now = c.end ?? PRICES[c.id] ?? c.start;
    return { id: c.id, start: c.start, now, pct: Math.round((now / c.start - 1) * 1000) / 10 };
  });
  const clamp = p => Math.max(-BOURSE.cardMaxPct, Math.min(BOURSE.cardMaxPct, p));
  const avg = rows.reduce((s, r) => s + clamp(r.pct), 0) / rows.length;
  const allUp = rows.every(r => r.pct > 0);
  const gain = Math.min(BOURSE.max, Math.max(0, Math.round(avg * BOURSE.perPct)) + (allUp ? BOURSE.allUpBonus : 0));
  return { rows, avg: Math.round(avg * 10) / 10, allUp, gain };
}
function bourseView(b) {
  const r = bourseResult(JSON.parse(b.cards));
  return { id: b.id, status: b.status, avg: r.avg, allUp: r.allUp, gain: b.gain ?? r.gain, endsIn: Math.max(0, b.ends_at - Date.now()), closedAt: b.closed_at,
    cards: r.rows.map(x => { const c = CARD.get(x.id); return { name: c?.name || x.id, image: c?.image, setName: SET.get(c?.setId)?.name, ...x }; }) };
}
const bourseState = userId => {
  const b = qBourse.open.get(userId);
  return { rules: BOURSE, ready: bourseFresh(), open: b ? bourseView(b) : null, last: qBourse.last.all(userId).map(bourseView) };
};
function settleBourse() {
  if (!bourseFresh()) return; // on attend les prix du jour
  for (const { id } of qBourse.due.all(Date.now())) {
    try {
      const done = tx(() => {
        const b = qBourse.byId.get(id), r = bourseResult(JSON.parse(b.cards));
        if (!qBourse.close.run(JSON.stringify(r.rows.map(x => ({ id: x.id, start: x.start, end: x.now }))), r.gain, Date.now(), id).changes) return null;
        if (r.gain > 0) changeCoins(b.user_id, r.gain, `bourse:${id}`, 'pp');
        return { userId: b.user_id, ...r };
      });
      if (!done) continue;
      notify(done.userId);
      const pct = n => `${n > 0 ? '+' : ''}${n.toLocaleString('fr-FR')} %`;
      dmUser(done.userId, `📈 Ton trio de la Bourse est terminé : ${done.rows.map(x => `${CARD.get(x.id)?.name || x.id} ${pct(x.pct)}`).join(', ')}. ${done.gain ? `Tu gagnes **${done.gain.toLocaleString('fr-FR')} Poképièces** !` : 'Pas de gain cette fois, et rien de perdu.'}`);
    } catch (e) { console.warn(`Bourse ${id} :`, e.message); }
  }
}
setInterval(settleBourse, 60_000).unref();

const miniGames = new Map(); // `${userId}:${jeu}` -> partie en cours
const miniPool = () => [...CARD.values()].filter(c => c.image && !c.noImage);
const pick = arr => arr[crypto.randomInt(arr.length)];
const shuffle = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
const qMiniToday = db.prepare(`SELECT COALESCE(SUM(delta), 0) AS s FROM ledger WHERE user_id = ? AND currency = 'pp' AND reason LIKE 'minijeu:%' AND created_at >= ?`);
const miniEarned = userId => qMiniToday.get(userId, parisMidnight(dayKey())).s;
// Crédite la récompense sans dépasser le plafond du jour ; renvoie ce qui a vraiment été gagné
function miniReward(userId, amount, game) {
  return tx(() => {
    const n = Math.min(amount, Math.max(0, MINI.dayMax - miniEarned(userId)));
    if (n > 0) changeCoins(userId, n, `minijeu:${game}`, 'pp');
    return { gained: n, earned: miniEarned(userId), pokepieces: q.userById.get(userId).pokepieces };
  });
}
const miniStatus = userId => ({ earned: miniEarned(userId), max: MINI.dayMax });
const miniCard = c => ({ image: c.image, name: c.name, setName: SET.get(c.setId)?.name, cls: c.cls, classLabel: classLabel(c.cls, SET.get(c.setId)?.serie), tier: c.tier });

function quizNew(userId) {
  const pool = miniPool();
  let c, choices;
  for (let t = 0; t < 30; t++) {
    c = pick(pool);
    // Les autres propositions viennent de préférence de la même extension (même style de carte)
    const names = [...new Set(SET.get(c.setId).cards.filter(o => o.name !== c.name).map(o => o.name))];
    const others = names.length >= 3 ? names : [...new Set(pool.map(o => o.name).filter(n => n !== c.name))];
    if (others.length < 3) continue;
    choices = shuffle([c.name, ...shuffle(others).slice(0, 3)]);
    break;
  }
  miniGames.set(`${userId}:quiz`, { cardId: c.id, choices });
  return { image: c.image, choices };
}

function duelNew(userId, streak = 0) {
  // Cartes d'au moins 0,50 € (sinon que des cartes à quelques centimes), avec assez d'écart de prix
  const pool = miniPool().filter(c => PRICES[c.id] >= 0.5);
  if (pool.length < 50) throw new HttpError(503, 'Les prix des cartes ne sont pas encore chargés, reviens dans quelques minutes');
  let a, b;
  for (let t = 0; t < 50; t++) {
    a = pick(pool); b = pick(pool);
    if (a.name !== b.name && Math.max(PRICES[a.id], PRICES[b.id]) / Math.min(PRICES[a.id], PRICES[b.id]) >= 1.5) break;
  }
  miniGames.set(`${userId}:duel`, { a: a.id, b: b.id, streak });
  return { streak, cards: [miniCard(a), miniCard(b)].map(({ image, name, setName }) => ({ image, name, setName })) };
}

function memoryNew(userId) {
  const pool = miniPool(), ids = [], names = new Set();
  while (ids.length < MINI.memoryPairs) { const c = pick(pool); if (!names.has(c.name)) { names.add(c.name); ids.push(c.id); } }
  miniGames.set(`${userId}:memory`, { board: shuffle([...ids, ...ids]), found: new Set(), open: null, moves: 0, done: false });
  return { size: MINI.memoryPairs * 2, moves: 0 };
}

const routes = {

  // ----- Mini-jeux -----
  'GET /api/bourse': (req, res) => {
    const u = requireUser(req);
    send(res, 200, bourseState(u.id));
  },
  // Cartes proposées : seulement celles du joueur, recherche par nom, les plus chères d'abord
  'GET /api/bourse/cartes': (req, res, url) => {
    const u = requireUser(req);
    const norm = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const text = norm((url.searchParams.get('q') || '').slice(0, 60)).trim();
    const mine = new Set(q.ownedAll.all(u.id).filter(r => r.qty > 0).map(r => r.card_id));
    const found = miniPool().filter(c => PRICES[c.id] >= BOURSE.minPrice && mine.has(c.id) && (!text || norm(c.name).includes(text)));
    found.sort((a, b) => PRICES[b.id] - PRICES[a.id]);
    send(res, 200, { total: found.length, cards: found.slice(0, 60).map(c => ({ id: c.id, name: c.name, image: c.image, setName: SET.get(c.setId)?.name, price: PRICES[c.id] })) });
  },
  'POST /api/bourse': async (req, res) => {
    const u = requireUser(req);
    const { cards } = await readJson(req);
    if (!Array.isArray(cards) || cards.length !== 3 || new Set(cards).size !== 3) throw new HttpError(400, 'Choisis 3 cartes différentes');
    if (!bourseFresh()) throw new HttpError(503, 'Les prix du jour arrivent, réessaie dans quelques minutes');
    for (const id of cards) {
      const c = typeof id === 'string' && CARD.get(id);
      if (!c || !(PRICES[id] >= BOURSE.minPrice)) throw new HttpError(400, `Choisis des cartes d'au moins ${BOURSE.minPrice} €`);
    }
    tx(() => {
      if (cards.some(id => !(q.ownedOne.get(u.id, id)?.qty > 0))) throw new HttpError(400, 'Choisis seulement des cartes de ton classeur');
      if (qBourse.open.get(u.id)) throw new HttpError(400, 'Tu as déjà un trio en cours');
      qBourse.insert.run(u.id, JSON.stringify(cards.map(id => ({ id, start: PRICES[id] }))), Date.now(), Date.now() + BOURSE.days * 86_400_000);
    });
    send(res, 200, bourseState(u.id));
  },
  'GET /api/jeux': (req, res) => {
    const u = requireUser(req);
    send(res, 200, { ...miniStatus(u.id), rewards: { quiz: MINI.quiz, duel: MINI.duel, duelBonus: MINI.duelStreakBonus, memoryMax: MINI.memoryReward(0) } });
  },
  'POST /api/jeux/quiz': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const key = `${u.id}:quiz`, g = miniGames.get(key);
    if (body.answer === undefined) return send(res, 200, { ...quizNew(u.id), ...miniStatus(u.id) });
    if (!g) throw new HttpError(400, 'Pas de question en cours');
    miniGames.delete(key);
    const c = CARD.get(g.cardId), ok = body.answer === c.name;
    const r = ok ? miniReward(u.id, MINI.quiz, 'quiz') : { gained: 0, ...miniStatus(u.id) };
    if (ok) notify(u.id);
    send(res, 200, { ok, answer: c.name, card: miniCard(c), ...r, max: MINI.dayMax });
  },
  'POST /api/jeux/duel': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const key = `${u.id}:duel`, g = miniGames.get(key);
    if (body.pick === undefined) return send(res, 200, { ...duelNew(u.id), ...miniStatus(u.id) });
    if (!g || ![0, 1].includes(body.pick)) throw new HttpError(400, 'Pas de duel en cours');
    miniGames.delete(key);
    const a = CARD.get(g.a), b = CARD.get(g.b), rarer = (PRICES[a.id] || 0) > (PRICES[b.id] || 0) ? 0 : 1, ok = body.pick === rarer;
    const streak = ok ? g.streak + 1 : 0;
    const r = ok ? miniReward(u.id, MINI.duel + (MINI.duelStreakBonus[streak] || 0), 'duel') : { gained: 0, ...miniStatus(u.id) };
    if (ok) notify(u.id);
    send(res, 200, { ok, rarer, streak, lost: ok ? 0 : g.streak, cards: [a, b].map(c => ({ ...miniCard(c), price: euro(PRICES[c.id] || 0) })), ...r, max: MINI.dayMax,
      next: ok ? duelNew(u.id, streak) : null });
  },
  'POST /api/jeux/memory': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const key = `${u.id}:memory`, g = miniGames.get(key);
    if (body.flip === undefined) return send(res, 200, { ...memoryNew(u.id), ...miniStatus(u.id) });
    const i = body.flip;
    if (!g || g.done || !Number.isInteger(i) || i < 0 || i >= g.board.length) throw new HttpError(400, 'Pas de partie en cours');
    if (g.found.has(i) || g.open === i) throw new HttpError(400, 'Carte déjà retournée');
    const image = CARD.get(g.board[i]).image;
    if (g.open === null) { g.open = i; return send(res, 200, { i, image, moves: g.moves }); }
    const j = g.open, match = g.board[i] === g.board[j];
    g.open = null; g.moves++;
    if (match) { g.found.add(i); g.found.add(j); }
    const out = { i, j, image, match, moves: g.moves };
    if (g.found.size === g.board.length) {
      g.done = true; miniGames.delete(key);
      Object.assign(out, { done: true, ...miniReward(u.id, MINI.memoryReward(g.moves), 'memory'), max: MINI.dayMax });
      notify(u.id);
    }
    send(res, 200, out);
  },
  // --- Connexion Discord ---
  'GET /auth/discord': (req, res) => {
    if (!CLIENT_ID || !CLIENT_SECRET) return send(res, 500, 'Discord OAuth non configuré (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET).');
    const state = crypto.randomBytes(16).toString('hex');
    oauthStates.set(state, Date.now() + 10 * 60_000);
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: 'code',
      redirect_uri: OAUTH_REDIRECT,
      scope: 'identify',
      state,
      prompt: 'none',
    });
    redirect(res, url.toString());
  },

  'GET /auth/callback': async (req, res, url) => {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const exp = oauthStates.get(state);
    oauthStates.delete(state);
    if (!code || !exp || exp < Date.now()) return redirect(res, '/?erreur=connexion');

    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: OAUTH_REDIRECT,
      }),
    });
    if (!tokenRes.ok) return redirect(res, '/?erreur=connexion');
    const { access_token } = await tokenRes.json();
    const meRes = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return redirect(res, '/?erreur=connexion');
    const me = await meRes.json();
    const avatar = me.avatar
      ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128`
      : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(me.id) >> 22n) % 6}.png`;
    const user = findOrCreateUser({ discordId: me.id, name: me.global_name || me.username, avatar });
    startSession(res, user);
  },

  // Connexion de test, sans Discord (uniquement si DEV_LOGIN=1)
  'GET /auth/dev': (req, res, url) => {
    if (!DEV_LOGIN) return send(res, 404, 'Introuvable');
    const name = (url.searchParams.get('name') || 'Testeur').slice(0, 32);
    const discordId = url.searchParams.get('id') || String(100000 + [...name].reduce((s, ch) => s * 31 + ch.charCodeAt(0), 7) % 900000);
    const user = findOrCreateUser({ discordId, name, avatar: null });
    startSession(res, user);
  },

  'POST /auth/logout': (req, res) => {
    const token = cookies(req).sid;
    if (token) q.deleteSession.run(token);
    send(res, 200, { ok: true }, { 'set-cookie': cookie('sid', '', 0) });
  },

  // --- Site ---
  'GET /api/config': (req, res) => {
    send(res, 200, { devLogin: DEV_LOGIN, discordLogin: Boolean(CLIENT_ID && CLIENT_SECRET) });
  },

  // Cadeau d'arrivée de TCG Pocket : une seule fois par compte
  'POST /api/pocket-gift': async (req, res) => {
    const u = requireUser(req);
    const after = tx(() => {
      if (q.hasClaim.get(u.id, POCKET_GIFT_KEY, 'always')) throw new HttpError(400, 'Cadeau déjà récupéré');
      q.insertClaim.run(u.id, POCKET_GIFT_KEY, 'always', Date.now());
      q.addPocket.run(POCKET_GIFT, u.id, POCKET_GIFT);
      return q.userById.get(u.id);
    });
    console.log(`Cadeau Pocket : ${u.name} (+${POCKET_GIFT})`);
    send(res, 200, { pocketPacks: after.pocket_packs });
  },

  // Airdrop sur une extension : une seule fois par compte
  'POST /api/set-gift': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const g = SET_GIFTS.find(g => g.key === body.key);
    if (!g) throw new HttpError(400, 'Cadeau inconnu');
    tx(() => {
      if (q.hasClaim.get(u.id, g.key, 'always')) throw new HttpError(400, 'Cadeau déjà récupéré');
      q.insertClaim.run(u.id, g.key, 'always', Date.now());
      q.setPackAdd.run(u.id, g.setId, g.n);
    });
    console.log(`Airdrop ${g.key} : ${u.name} (+${g.n})`);
    send(res, 200, { setPacks: setPacksMap(u.id), setId: g.setId, setGift: setGiftFor(u.id) });
  },

  'GET /api/me': async (req, res) => {
    const u = currentUser(req);
    send(res, u ? 200 : 401, u ? await meOut(u) : { error: 'non connecté' });
  },

  'GET /api/sets': (req, res) => {
    const u = currentUser(req);
    const owned = new Set(u ? q.ownedAll.all(u.id).map(r => r.card_id) : []);
    send(res, 200, {
      convert: { rate: CONVERT_RATE, min: CONVERT_MIN, max: CONVERT_DAY_MAX },
      dailyPoke: DAILY_POKE,
      events: activeEvents().map(eventOut),
      favorites: u ? q.favsOf.all(u.id).map(r => r.set_id).filter(id => SET.has(id)) : [],
      mystery: {
        id: MYSTERY_SET.id, name: MYSTERY_SET.name, total: MYSTERY_SET.cards.length, sets: catalog.sets.length,
        pack: { label: MYSTERY_SET.pack.label, price: MYSTERY_SET.pack.price, size: MYSTERY_SET.pack.size }, rates: MYSTERY_SET.rates,
      },
      sets: catalog.sets.map(s => ({
        id: s.id, name: s.name, logo: s.logo, serie: s.serie, serieName: s.serieName, releaseDate: s.releaseDate,
        total: s.cards.length, owned: s.cards.filter(c => owned.has(c.id)).length,
        pack: { label: s.pack.label, price: packPrice(s), basePrice: s.pack.price, size: s.pack.size }, rates: s.rates,
        cover: s.cards.find(c => c.tier === 'X')?.image || s.cards.find(c => c.image)?.image || null,
      })),
    });
  },

  'POST /api/open': async (req, res) => {
    const u = requireUser(req);
    // Anti-script : une ouverture toutes les OPEN_GAP_MS au plus par joueur (l'animation dure bien plus longtemps)
    const now = Date.now();
    if (now - (lastOpenAt.get(u.id) || 0) < OPEN_GAP_MS) throw new HttpError(429, 'Doucement ! Attends une seconde entre deux ouvertures');
    lastOpenAt.set(u.id, now);
    const body = await readJson(req);
    if (body.theme) return openTheme(u, res);
    const set = body.setId === MYSTERY_SET.id ? MYSTERY_SET : SET.get(body.setId);
    if (!set) throw new HttpError(400, 'Extension inconnue');
    if (body.gold) return openGold(u, set, res);

    currentHunt(); // crée la chasse de la semaine si besoin, avant la transaction
    // count = 1 ou 10. Avec free, on utilise d'abord les boosters gratuits, le reste est payé en Poképièces.
    const count = body.count === 10 ? 10 : 1;
    const result = tx(() => {
      const me = q.userById.get(u.id); // relu dans la transaction
      const fp = freePacksOf(me);
      // Boosters offerts sur cette extension (airdrop), puis boosters Pocket offerts, avant les boosters gratuits
      const setUsed = body.free ? Math.min(q.setPackGet.get(u.id, set.id)?.n || 0, count) : 0;
      if (setUsed) q.setPackUse.run(setUsed, u.id, set.id, setUsed);
      const pocketUsed = body.free && set.serie === 'tcgp' ? Math.min(me.pocket_packs, count - setUsed) + setUsed : setUsed;
      if (pocketUsed > setUsed) q.addPocket.run(-(pocketUsed - setUsed), u.id, -(pocketUsed - setUsed));
      const freeUsed = body.free ? Math.min(fp.freePacks, count - pocketUsed) : 0;
      if (body.free && count === 1 && pocketUsed + freeUsed < 1) throw new HttpError(400, 'Plus de booster gratuit, le prochain arrive bientôt');
      const paid = count - pocketUsed - freeUsed;
      if (freeUsed > 0) {
        const wasFull = fp.freePacks >= FREE_PACK_MAX; // le minuteur repart dès qu'on passe sous le maximum
        q.setFreePacks.run(fp.freePacks - freeUsed, wasFull ? Date.now() : fp.freeAt, u.id);
      }
      const price = packPrice(set); // -30 % pendant une promo
      if (paid > 0) {
        const p = q.userById.get(u.id).pokepieces;
        if (p < paid * price) {
          throw new HttpError(400, `Pas assez de Poképièces : ${paid} booster${paid > 1 ? 's' : ''} à payer = ${paid * price} Poképièces`);
        }
        changeCoins(u.id, -paid * price, `booster:${set.id}${paid > 1 ? ` x${paid}` : ''}`, 'pp');
      }
      const packs = drawAndGive(u.id, set, count);
      q.insertOpen.run(u.id, set.id, count, pocketUsed + freeUsed, paid * price, JSON.stringify(packs.map(p => p.map(c => c.id))), Date.now());
      const after = q.userById.get(u.id);
      return { packs, cards: packs[0], freeUsed: pocketUsed + freeUsed, pocketUsed, paid, pokepieces: after.pokepieces, ...freePacksOf(after),
        pocketPacks: after.pocket_packs, setPacks: setPacksMap(u.id),
        pity: after.pity, goldPacks: after.gold_packs, themeAvailable: after.theme_last !== dayKey() };
    });
    notify(u.id);
    announce(u, result.packs.flat());
    announceSpecial(u, result.packs, set.name);
    send(res, 200, result);
  },

  // Chasse de la semaine
  'GET /api/hunt': (req, res) => {
    requireUser(req);
    const h = currentHunt();
    if (!h) return send(res, 200, null);
    const c = CARD.get(h.card_id);
    const w = h.winner_id && q.userById.get(h.winner_id);
    const prev = q.huntGet.get(addDays(h.week, -7));
    const pc = prev && CARD.get(prev.card_id), pw = prev?.winner_id && q.userById.get(prev.winner_id);
    send(res, 200, {
      week: h.week, endsIn: parisMidnight(addDays(h.week, 7)) - Date.now(), reward: HUNT_REWARD,
      card: c ? cardOut(c) : null,
      winner: w ? { id: w.id, name: w.name, avatar: w.avatar, at: h.won_at } : null,
      previous: pc ? { card: cardOut(pc), winner: pw ? { id: pw.id, name: pw.name } : null } : null,
    });
  },

  // Booster du jour (un seul Pokémon, toutes extensions) : infos pour la boutique
  'GET /api/theme': (req, res) => {
    const u = requireUser(req);
    const t = themeOfDay();
    const best = [...t.cards].sort((a, b) => PITY_CLASSES.indexOf(a.cls) - PITY_CLASSES.indexOf(b.cls)).filter(c => PITY_CLASSES.indexOf(c.cls) >= 0);
    send(res, 200, {
      name: t.name, total: t.cards.length, size: t.size, available: u.theme_last !== dayKey(),
      covers: (best.length ? best : t.cards).slice(0, 3).map(c => c.image), resetIn: parisMidnight(addDays(dayKey(), 1)) - Date.now(),
    });
  },

  // --- Missions, succès, série de connexion ---
  'GET /api/missions': (req, res) => {
    const u = requireUser(req);
    send(res, 200, missionsOf(u));
  },

  'POST /api/missions/claim': async (req, res) => {
    const u = requireUser(req);
    const { key } = await readJson(req);
    const today = dayKey(), week = `W${weekStartKey(today)}`;
    const reward = tx(() => {
      const fresh = q.userById.get(u.id);
      const m = missionsOf(fresh);
      if (key === 'streak') {
        if (!m.streak.canClaim) throw new HttpError(400, 'Série déjà récupérée aujourd\'hui');
        const r = STREAK_REWARDS[m.streak.next - 1];
        q.setStreak.run(m.streak.next, today, u.id);
        grant(u.id, r, `serie:jour${m.streak.next}`);
        return { ...r, day: m.streak.next };
      }
      const all = [
        ...m.daily.map(x => [x, today]), [m.dailyBonus, today], ...m.weekly.map(x => [x, week]), [m.weeklyBonus, week],
        ...m.achievements.map(x => [x, 'always']),
      ];
      const found = all.find(([x]) => x.key === key);
      if (!found) throw new HttpError(404, 'Mission inconnue');
      const [x, period] = found;
      if (x.claimed) throw new HttpError(400, 'Déjà récupérée');
      if (x.goal ? x.progress < x.goal : !x.ready) throw new HttpError(400, 'Pas encore terminée');
      q.insertClaim.run(u.id, key, period, Date.now());
      grant(u.id, x.reward, `mission:${key}`);
      return x.reward;
    });
    notify(u.id);
    send(res, 200, { reward, ...publicUser(q.userById.get(u.id)), missions: missionsOf(q.userById.get(u.id)) });
  },

  // --- Wishlist ---
  'POST /api/wishlist': async (req, res) => {
    const u = requireUser(req);
    const { cardId, on } = await readJson(req);
    if (!CARD.has(cardId)) throw new HttpError(400, 'Carte inconnue');
    if (on) q.wishAdd.run(u.id, cardId, Date.now()); else q.wishDel.run(u.id, cardId);
    send(res, 200, { wishlist: q.wishOf.all(u.id).map(r => r.card_id) });
  },

  // Wishlist d'un joueur, avec pour chaque carte qui l'a en double
  'GET /api/wishlist': (req, res, url) => {
    const u = targetUser(req, url);
    send(res, 200, q.wishOf.all(u.id).filter(r => CARD.has(r.card_id)).map(r => {
      const owners = q.owners.all(r.card_id, u.id);
      return { ...cardOut(CARD.get(r.card_id)), have: (q.ownedOne.get(u.id, r.card_id)?.qty || 0),
        doubles: owners.filter(o => o.qty > 1).length, owners: owners.slice(0, 5) };
    }));
  },

  // Qui possède une carte (pour proposer un échange)
  'GET /api/card/owners': (req, res, url) => {
    const u = requireUser(req);
    const id = url.searchParams.get('id');
    if (!CARD.has(id)) throw new HttpError(400, 'Carte inconnue');
    send(res, 200, q.owners.all(id, u.id));
  },

  // Progression extension par extension, détaillée par rareté (vue « Extensions » du classeur)
  'GET /api/collection/summary': (req, res, url) => {
    const u = targetUser(req, url);
    const owned = new Set(q.ownedAll.all(u.id).map(r => r.card_id));
    const ORDER = Object.keys(CLASS_LABEL);
    // Paliers de récompense : seulement pour son propre classeur
    const steps = u.id === currentUser(req).id ? new Map(setProgress(u.id).map(p => [p.set.id, p.milestones])) : null;
    send(res, 200, catalog.sets.map(s => {
      const by = {};
      let n = 0;
      for (const c of s.cards) {
        const e = (by[c.cls] ||= [0, 0]);
        e[1]++;
        if (owned.has(c.id)) { e[0]++; n++; }
      }
      return {
        id: s.id, name: s.name, logo: s.logo, serie: s.serie, serieName: s.serieName, releaseDate: s.releaseDate,
        cover: s.cards.find(c => c.tier === 'X')?.image || s.cards[0]?.image || null,
        total: s.cards.length, owned: n,
        byClass: ORDER.filter(k => by[k]).map(k => [k, by[k][0], by[k][1]]),
        ...(steps ? { milestones: steps.get(s.id).map(({ pct, label, need, reward, claimed, ready }) => ({ pct, label, need, reward, claimed, ready })) } : {}),
      };
    }));
  },

  // Récompense d'un palier d'extension (50 %, 75 %, 100 %), ou de tous les paliers atteints ({ all: true })
  'POST /api/set-reward': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const total = { pp: 0, free: 0, gold: 0 };
    const claimed = tx(() => {
      const list = setProgress(u.id).flatMap(p => p.milestones.map(m => ({ ...m, set: p.set })))
        .filter(m => (body.all ? true : m.set.id === body.setId && m.pct === Number(body.pct)));
      if (!body.all && !list.length) throw new HttpError(404, 'Palier inconnu');
      if (!body.all && list[0].claimed) throw new HttpError(400, 'Déjà récupéré');
      if (!body.all && !list[0].ready) throw new HttpError(400, `Il te faut ${list[0].need} cartes de ${list[0].set.name}`);
      const ready = list.filter(m => m.ready);
      if (!ready.length) throw new HttpError(400, 'Aucun palier à récupérer');
      for (const m of ready) {
        q.insertClaim.run(u.id, m.key, 'always', Date.now());
        grant(u.id, m.reward, `extension:${m.set.id}:${m.pct}`);
        for (const k of Object.keys(total)) total[k] += m.reward[k] || 0;
      }
      return ready.length;
    });
    notify(u.id);
    const after = q.userById.get(u.id);
    send(res, 200, { claimed, reward: total, ...publicUser(after) });
  },

  'GET /api/collection': (req, res, url) => {
    const u = targetUser(req, url);
    if (url.searchParams.get('set') === 'all') {
      // Toutes les extensions : format compact (une ligne par carte), le navigateur reconstruit les cartes
      const qty = new Map(q.ownedAll.all(u.id).map(r => [r.card_id, r.qty]));
      const locked = new Set(q.locksOf.all(u.id).map(r => r.card_id));
      return send(res, 200, {
        all: true,
        classes: { label: CLASS_LABEL },
        sets: catalog.sets.map(s => ({ id: s.id, name: s.name, rates: Object.fromEntries(s.rates.map(r => [r.cls, r.chance])) })),
        fields: ['id', 'name', 'image', 'number', 'tier', 'rarity', 'set', 'cls', 'odds', 'qty', 'lang', 'locked', 'sell', 'price'],
        cards: catalog.sets.flatMap((s, si) => s.cards.map(c =>
          [c.id, c.name, c.image, c.number, c.tier, c.rarity, si, c.cls, +c.odds.toPrecision(4), qty.get(c.id) || 0, c.lang || 0, locked.has(c.id) ? 1 : 0, c.sell, PRICES[c.id] || 0])),
      });
    }
    const set = SET.get(url.searchParams.get('set'));
    if (!set) throw new HttpError(400, 'Extension inconnue');
    const qty = new Map(q.ownedAll.all(u.id).map(r => [r.card_id, r.qty]));
    const locked = new Set(q.locksOf.all(u.id).map(r => r.card_id));
    send(res, 200, {
      set: { id: set.id, name: set.name, logo: set.logo },
      cards: set.cards.map(c => cardOut(c, { qty: qty.get(c.id) || 0, sell: c.sell, locked: locked.has(c.id) })),
    });
  },

  // Boosters favoris (onglet « ⭐ Favoris » de la boutique)
  'POST /api/favorites': async (req, res) => {
    const u = requireUser(req);
    const { setId, on } = await readJson(req);
    if (!SET.has(setId)) throw new HttpError(400, 'Extension inconnue');
    if (on) q.favAdd.run(u.id, setId, Date.now()); else q.favDel.run(u.id, setId);
    send(res, 200, { favorites: q.favsOf.all(u.id).map(r => r.set_id).filter(id => SET.has(id)) });
  },

  // Cadenas : une carte verrouillée n'est ni revendue avec les doubles, ni échangeable
  'GET /api/locks': (req, res) => {
    const u = requireUser(req);
    send(res, 200, q.locksOf.all(u.id).map(r => r.card_id));
  },

  'POST /api/locks': async (req, res) => {
    const u = requireUser(req);
    const { cardId, on } = await readJson(req);
    if (!CARD.has(cardId)) throw new HttpError(400, 'Carte inconnue');
    if (on) {
      if (!(q.ownedOne.get(u.id, cardId)?.qty > 0)) throw new HttpError(400, 'Tu ne possèdes pas cette carte');
      q.lockAdd.run(u.id, cardId, Date.now());
    } else q.lockDel.run(u.id, cardId);
    send(res, 200, { locks: q.locksOf.all(u.id).map(r => r.card_id) });
  },

  // Recycle les doubles (on garde toujours 1 exemplaire, et les cartes verrouillées ne bougent pas).
  // body.classes : classes de rareté à recycler (toutes si absent) ; body.setId : une seule extension.
  'POST /api/sell-doubles': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const only = Array.isArray(body.classes) ? new Set(body.classes.filter(k => typeof k === 'string')) : null;
    if (only && !only.size) throw new HttpError(400, 'Choisis au moins une rareté à recycler');
    const result = tx(() => {
      let sold = 0, gained = 0;
      const locked = new Set(q.locksOf.all(u.id).map(r => r.card_id));
      for (const row of q.ownedDoubles.all(u.id)) {
        const c = CARD.get(row.card_id);
        if (!c || locked.has(c.id) || (body.setId && c.setId !== body.setId) || (only && !only.has(c.cls))) continue;
        const extra = row.qty - 1;
        sold += extra;
        gained += extra * c.sell;
        q.setQty.run(1, u.id, row.card_id);
      }
      if (gained > 0) changeCoins(u.id, gained, 'recyclage doubles', 'pp');
      return { sold, gained, pokepieces: q.userById.get(u.id).pokepieces };
    });
    notify(u.id);
    send(res, 200, result);
  },

  // Daily du site en Poképièces : retiré (on garde seulement les boosters gratuits). Le daily CasinoCoins reste sur Discord.
  'POST /api/daily': (req, res) => {
    const u = requireUser(req);
    throw new HttpError(410, `${u.name}, la récompense du jour a été retirée : profite des boosters gratuits !`);
  },

  // Conversion à sens unique : CasinoCoins -> Poképièces
  'POST /api/convert': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const n = Number(body.amount);
    if (!Number.isInteger(n) || n < CONVERT_MIN || n > 10_000_000) {
      throw new HttpError(400, n > 10_000_000 ? 'Montant trop grand (10 000 000 max.)' : `Convertis au moins ${CONVERT_MIN} CasinoCoins`);
    }
    const gained = Math.floor(n / CONVERT_RATE);
    const spent = gained * CONVERT_RATE; // on ne prend que ce qui se convertit en entier

    if (!LECAZ) {
      const after = tx(() => {
        checkConvertRoom(u.id, spent);
        changeCoins(u.id, -spent, 'conversion', 'cc');
        changeCoins(u.id, gained, 'conversion', 'pp');
        return q.userById.get(u.id);
      });
      notify(u.id);
      return send(res, 200, { spent, gained, ...(await meOut(after)) });
    }

    // Avec Lecaz : 1) on débite les jetons au casino, 2) on crédite les Poképièces ici,
    // 3) si l'étape 2 échoue, on rembourse les jetons.
    // Plafond vérifié et réservé avant le débit Lecaz (asynchrone), pour que deux demandes en même temps ne le dépassent pas
    checkConvertRoom(u.id, spent);
    convertPending.set(u.id, (convertPending.get(u.id) || 0) + spent);
    const release = () => { const r = (convertPending.get(u.id) || 0) - spent; if (r > 0) convertPending.set(u.id, r); else convertPending.delete(u.id); };
    let debit;
    try { debit = await lecaz('POST', '/holoclub/debit', { discordId: u.discord_id, amount: spent, reason: 'conversion Poképièces' }); }
    catch (e) { release(); throw e; }
    let after;
    try {
      after = tx(() => {
        q.ledger.run(u.id, -spent, 'lecaz', 'conversion', Date.now()); // trace des jetons pris chez Lecaz
        changeCoins(u.id, gained, 'conversion', 'pp');
        return q.userById.get(u.id);
      });
      release(); // la conversion est maintenant comptée dans le ledger
    } catch (e) {
      release();
      await lecaz('POST', '/holoclub/credit', { discordId: u.discord_id, amount: spent, reason: 'remboursement conversion' })
        .catch(err => console.error(`REMBOURSEMENT LECAZ ÉCHOUÉ : ${u.discord_id} ${spent} jetons`, err.message));
      throw e;
    }
    notify(u.id);
    send(res, 200, { spent, gained, ...publicUser(after), coins: debit.coins, casino: 'lecaz' });
  },

  // --- Profils publics ---
  'GET /api/profile': (req, res, url) => {
    const me = requireUser(req);
    const u = q.userById.get(Number(url.searchParams.get('id')));
    if (!u) throw new HttpError(404, 'Joueur introuvable');
    const st = q.profileStats.get(u.id, u.id, u.id, u.id, u.id);
    const total = CARD.size;
    send(res, 200, {
      id: u.id, name: u.name, avatar: u.avatar, createdAt: u.created_at, isAdmin: ADMINS.has(u.discord_id), isMe: u.id === me.id,
      distinctCards: st.distinct_cards, totalCards: st.total_cards, packs: st.packs + u.packs_bonus, trades: st.trades,
      badge: u.badge || null, badgeNote: u.badge_note || null, badgeColor: u.badge_color || null,
      custom: profileOf(u),
      luck: luckOf(u.id), luckMin: LUCK_MIN_PACKS, huntsWon: q.huntsWon.get(u.id).n, godPacks: q.godCount.get(u.id).n,
      completion: st.distinct_cards / total, catalogSize: total,
      setsDone: setProgress(u.id).filter(p => p.owned >= p.total).map(p => ({ id: p.set.id, name: p.set.name, logo: p.set.logo })),
      ...(u.id === me.id ? { dm: wantsDm(u) } : {}),
      showcase: showcaseOf(u.id),
      wishlist: q.wishOf.all(u.id).slice(0, 30).map(r => CARD.get(r.card_id) && cardOut(CARD.get(r.card_id))).filter(Boolean),
      pulls: q.userPulls.all(u.id).map(r => CARD.get(r.card_id) && { ...cardOut(CARD.get(r.card_id)), at: r.created_at }).filter(Boolean),
    });
  },

  'GET /api/players': (req, res) => {
    requireUser(req);
    send(res, 200, db.prepare(`SELECT u.id, u.name, u.avatar, COUNT(o.card_id) AS distinct_cards FROM users u
      LEFT JOIN owned o ON o.user_id = u.id GROUP BY u.id ORDER BY distinct_cards DESC, u.name`).all());
  },

  // Personnalisation de son propre profil
  'POST /api/profile/custom': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const patch = {};
    if ('bio' in body && typeof body.bio !== 'string') throw new HttpError(400, 'Bio invalide');
    if ('fav' in body && body.fav && typeof body.fav !== 'string') throw new HttpError(400, 'Carte inconnue');
    if ('bio' in body) patch.bio = String(body.bio || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
    if ('color' in body) { if (!PROFILE_COLORS.includes(body.color)) throw new HttpError(400, 'Couleur inconnue'); patch.color = body.color; }
    if ('banner' in body) { if (!PROFILE_BANNERS.includes(body.banner)) throw new HttpError(400, 'Bannière inconnue'); patch.banner = body.banner; }
    if ('type' in body) { if (!PROFILE_TYPES.includes(body.type)) throw new HttpError(400, 'Type inconnu'); patch.type = body.type; }
    if ('dm' in body) patch.dm = body.dm !== false; // messages privés Discord (échanges, enchères)
    if ('fav' in body) {
      if (body.fav && !(q.ownedOne.get(u.id, body.fav)?.qty > 0)) throw new HttpError(400, 'Tu ne possèdes pas cette carte');
      patch.fav = body.fav || '';
    }
    saveProfile(u, patch);
    send(res, 200, profileOf(q.userById.get(u.id)));
  },

  // Vitrine : ajoute ou retire une carte (on: true/false)
  'POST /api/showcase': async (req, res) => {
    const u = requireUser(req);
    const { cardId, on } = await readJson(req);
    if (!CARD.has(cardId)) throw new HttpError(400, 'Carte inconnue');
    const result = tx(() => {
      const cur = q.showcaseOf.all(u.id).map(r => r.card_id).filter(id => (q.ownedOne.get(u.id, id)?.qty || 0) > 0);
      let next = cur.filter(id => id !== cardId);
      if (on) {
        if (!(q.ownedOne.get(u.id, cardId)?.qty > 0)) throw new HttpError(400, 'Tu ne possèdes pas cette carte');
        if (next.length >= SHOWCASE_MAX) throw new HttpError(400, `Ta vitrine est pleine (${SHOWCASE_MAX} cartes max)`);
        next.push(cardId);
      }
      q.showcaseClear.run(u.id);
      next.forEach((id, i) => q.showcaseAdd.run(u.id, i, id));
      return next;
    });
    send(res, 200, { showcase: result });
  },

  // --- Échanges entre joueurs ---
  'GET /api/trades': (req, res) => {
    const u = requireUser(req);
    send(res, 200, q.tradesOf.all(u.id, u.id).map(t => tradeOut(t, u.id)));
  },

  'POST /api/trades': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const to = q.userById.get(Number(body.to));
    if (!to || to.id === u.id) throw new HttpError(400, 'Choisis un autre joueur');
    const give = cardList(body.give || []), want = cardList(body.want || []);
    const givePP = Number(body.givePP || 0), wantPP = Number(body.wantPP || 0);
    for (const n of [givePP, wantPP]) if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new HttpError(400, 'Poképièces : entre 0 et 1 000 000');
    if (!give.length && !want.length && !givePP && !wantPP) throw new HttpError(400, 'L\'échange est vide');
    for (const [id, n] of give) if ((q.ownedOne.get(u.id, id)?.qty || 0) < n) throw new HttpError(400, `Tu n'as pas assez d'exemplaires de ${CARD.get(id).name}`);
    for (const [id, n] of want) if ((q.ownedOne.get(to.id, id)?.qty || 0) < n) throw new HttpError(400, `${to.name} n'a pas assez d'exemplaires de ${CARD.get(id).name}`);
    for (const [id] of give) if (q.lockOne.get(u.id, id)) throw new HttpError(400, `Tu as verrouillé ${CARD.get(id).name} 🔒 : retire le cadenas pour l'échanger`);
    for (const [id] of want) if (q.lockOne.get(to.id, id)) throw new HttpError(400, `${to.name} a verrouillé ${CARD.get(id).name} 🔒`);
    if (givePP > u.pokepieces) throw new HttpError(400, 'Tu n\'as pas assez de Poképièces');
    const now = Date.now();
    const r = q.insertTrade.run(u.id, to.id, JSON.stringify(give), JSON.stringify(want), givePP, wantPP,
      String(body.message || '').trim().slice(0, 140) || null, now, now);
    notify(to.id);
    const t = q.tradeById.get(Number(r.lastInsertRowid));
    dmUser(to, `⇄ **${u.name}** te propose un échange sur HoloClub : ${tradeSummary(t)}.${t.message ? ` « ${t.message} »` : ''} Va dans l'onglet Échanges pour répondre.`);
    send(res, 200, { id: t.id });
  },

  // Accepter (le destinataire), refuser (le destinataire) ou annuler (l'auteur)
  'POST /api/trades/action': async (req, res) => {
    const u = requireUser(req);
    const { id, action } = await readJson(req);
    const t = q.tradeById.get(Number(id));
    if (!t) throw new HttpError(404, 'Échange introuvable');
    if (t.status !== 'pending') throw new HttpError(409, 'Cet échange est déjà terminé');
    if (action === 'cancel') {
      if (t.from_user !== u.id) throw new HttpError(403, 'Ce n\'est pas ton échange');
      q.setTradeStatus.run('cancelled', Date.now(), t.id);
    } else if (action === 'refuse') {
      if (t.to_user !== u.id) throw new HttpError(403, 'Ce n\'est pas ton échange');
      q.setTradeStatus.run('refused', Date.now(), t.id);
    } else if (action === 'accept') {
      if (t.to_user !== u.id) throw new HttpError(403, 'Ce n\'est pas ton échange');
      // Tout ou rien : on revérifie chaque carte et chaque solde au moment d'accepter
      tx(() => {
        for (const [cid, n] of JSON.parse(t.give)) { takeCard(t.from_user, cid, n); giveCard(t.to_user, cid, n); }
        for (const [cid, n] of JSON.parse(t.want)) { takeCard(t.to_user, cid, n); giveCard(t.from_user, cid, n); }
        if (t.give_pp) { changeCoins(t.from_user, -t.give_pp, `echange:${t.id}`, 'pp'); changeCoins(t.to_user, t.give_pp, `echange:${t.id}`, 'pp'); }
        if (t.want_pp) { changeCoins(t.to_user, -t.want_pp, `echange:${t.id}`, 'pp'); changeCoins(t.from_user, t.want_pp, `echange:${t.id}`, 'pp'); }
        if (q.setTradeStatus.run('accepted', Date.now(), t.id).changes !== 1) throw new HttpError(409, 'Cet échange est déjà terminé');
      });
    } else {
      throw new HttpError(400, 'Action inconnue');
    }
    notify(t.from_user);
    notify(t.to_user);
    if (action === 'accept') dmUser(t.from_user, `✅ **${u.name}** a accepté ton échange sur HoloClub (${tradeSummary(t)}).`);
    if (action === 'refuse') dmUser(t.from_user, `❌ **${u.name}** a refusé ton échange sur HoloClub (${tradeSummary(t)}).`);
    send(res, 200, tradeOut({ ...q.tradeById.get(t.id), ...q.tradesOf.all(u.id, u.id).find(x => x.id === t.id) }, u.id));
  },

  // --- Admin (comptes listés dans ADMIN_DISCORD_IDS) ---
  'GET /api/admin/users': (req, res) => {
    requireAdmin(req);
    send(res, 200, q.adminUsers.all().map(u => ({
      id: u.id, name: u.name, avatar: u.avatar, discordId: u.discord_id, isAdmin: ADMINS.has(u.discord_id),
      pokepieces: u.pokepieces, ...freePacksOf(u), distinctCards: u.distinct_cards, totalCards: u.total_cards,
      packsOpened: u.packs_opened, lastOpen: u.last_open, createdAt: u.created_at,
      badge: u.badge || '', badgeNote: u.badge_note || '', badgeColor: u.badge_color || '', bio: profileOf(u).bio,
    })));
  },

  // Étiquette de modération affichée sur le profil (TRICHEUR…). Vide = retirée.
  'POST /api/admin/badge': async (req, res) => {
    const admin = requireAdmin(req);
    const body = await readJson(req);
    const target = q.userById.get(Number(body.userId));
    if (!target) throw new HttpError(404, 'Joueur introuvable');
    const badge = String(body.badge || '').trim().slice(0, 20);
    const note = badge ? String(body.note || '').trim().slice(0, 200) : '';
    const color = badge && BADGE_COLOR.test(body.color || '') ? body.color.toLowerCase() : '';
    q.setBadge.run(badge, note, color, target.id);
    q.insertAdminLog.run(admin.id, target.id, 0, 0, badge ? `étiquette : ${badge}` : 'étiquette retirée', Date.now());
    send(res, 200, { badge, badgeNote: note, badgeColor: color });
  },

  // Efface la bio d'un joueur (modération)
  'POST /api/admin/clear-bio': async (req, res) => {
    const admin = requireAdmin(req);
    const target = q.userById.get(Number((await readJson(req)).userId));
    if (!target) throw new HttpError(404, 'Joueur introuvable');
    saveProfile(target, { bio: '' });
    q.insertAdminLog.run(admin.id, target.id, 0, 0, 'bio effacée', Date.now());
    send(res, 200, { ok: true });
  },

  // Don (ou retrait) de Poképièces et de boosters gratuits à un joueur
  'POST /api/admin/give': async (req, res) => {
    const admin = requireAdmin(req);
    const body = await readJson(req);
    const target = q.userById.get(Number(body.userId));
    if (!target) throw new HttpError(404, 'Joueur introuvable');
    const pp = Number(body.pokepieces || 0), free = Number(body.freePacks || 0);
    if (!Number.isInteger(pp) || Math.abs(pp) > 1_000_000) throw new HttpError(400, 'Poképièces : nombre entier entre -1 000 000 et 1 000 000');
    if (!Number.isInteger(free) || Math.abs(free) > 100) throw new HttpError(400, 'Boosters gratuits : nombre entier entre -100 et 100');
    if (!pp && !free) throw new HttpError(400, 'Rien à donner');
    const reason = String(body.reason || '').trim().slice(0, 80);
    const after = tx(() => {
      if (pp) changeCoins(target.id, pp, `admin:${admin.name}${reason ? ` (${reason})` : ''}`.slice(0, 120), 'pp');
      if (free) {
        const fp = freePacksOf(q.userById.get(target.id));
        const count = Math.max(0, Math.min(999, fp.freePacks + free)); // un don peut dépasser le stock normal de 20
        q.setFreePacks.run(count, count >= FREE_PACK_MAX ? Date.now() : fp.freeAt, target.id);
      }
      q.insertAdminLog.run(admin.id, target.id, pp, free, reason || null, Date.now());
      return q.userById.get(target.id);
    });
    notify(target.id);
    send(res, 200, { id: after.id, name: after.name, pokepieces: after.pokepieces, ...freePacksOf(after) });
  },

  // Journal des ouvertures de boosters (tous les joueurs, ou un seul avec ?user=)
  'GET /api/admin/opens': (req, res, url) => {
    requireAdmin(req);
    const user = url.searchParams.get('user') ? Number(url.searchParams.get('user')) : null;
    const before = url.searchParams.get('before') ? Number(url.searchParams.get('before')) : null;
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 40));
    const RANK = ['RGB', 'HR', 'SIR', 'SH', 'IR', 'UR', 'PIKA', 'H1', 'RH', 'R', 'U', 'C'];
    send(res, 200, q.opens.all(user, user, before, before, limit).map(o => {
      const ids = o.cards ? JSON.parse(o.cards).flat() : null;
      const cards = (ids || []).map(id => CARD.get(id)).filter(Boolean);
      const hits = cards.filter(c => c.tier === 'H' || c.tier === 'X')
        .sort((a, b) => RANK.indexOf(a.cls) - RANK.indexOf(b.cls))
        .map(c => ({ id: c.id, name: c.name, image: c.image, tier: c.tier, cls: c.cls, rarity: c.rarity, classLabel: classLabel(c.cls, SET.get(c.setId)?.serie) }));
      return {
        id: o.id, userId: o.user_id, name: o.name, avatar: o.avatar, setId: o.set_id, setName: (o.set_id === MYSTERY_SET.id ? MYSTERY_SET : SET.get(o.set_id))?.name || o.set_id,
        count: o.count, freeUsed: o.free_used, paidPP: o.paid_pp, nbCards: ids ? ids.length : null, hits, at: o.created_at,
      };
    }));
  },

  'GET /api/admin/log': (req, res) => {
    requireAdmin(req);
    send(res, 200, q.adminLog.all().map(l => ({
      id: l.id, admin: l.admin_name, user: l.user_name, pokepieces: l.pokepieces, freePacks: l.free_packs, reason: l.reason, at: l.created_at,
    })));
  },

  // --- Enchères ---
  'GET /api/auctions': (req, res) => {
    const u = requireUser(req);
    settleDueAuctions();
    send(res, 200, {
      open: q.auctionsOpen.all().map(a => auctionOut(a, u.id)),
      mine: q.auctionsMine.all(u.id, u.id).map(a => auctionOut(a, u.id)),
      recent: q.auctionsClosed.all().filter(a => a.status === 'sold').slice(0, 12).map(a => auctionOut(a, u.id)),
      rules: AUCTION,
    });
  },

  // Mettre une de ses cartes aux enchères : elle quitte le classeur jusqu'à la fin de la vente
  'POST /api/auctions': async (req, res) => {
    const u = requireUser(req);
    const { cardId, price, hours } = await readJson(req);
    const c = CARD.get(cardId);
    if (!c) throw new HttpError(400, 'Carte inconnue');
    const p = Number(price), h = Number(hours);
    if (!Number.isInteger(p) || p < AUCTION.minPrice || p > AUCTION.maxPrice) throw new HttpError(400, `Prix de départ : entre ${AUCTION.minPrice} et ${AUCTION.maxPrice.toLocaleString('fr-FR')} Poképièces`);
    if (!AUCTION.durations.includes(h)) throw new HttpError(400, 'Durée invalide');
    const a = tx(() => {
      if (q.auctionsOpenBy.get(u.id).n >= AUCTION.maxOpen) throw new HttpError(400, `${AUCTION.maxOpen} ventes en cours au maximum`);
      if (q.lockOne.get(u.id, c.id)) throw new HttpError(400, `${c.name} est verrouillée 🔒 : retire le cadenas pour la vendre`);
      if (!(q.ownedOne.get(u.id, c.id)?.qty > 0)) throw new HttpError(400, 'Tu ne possèdes pas cette carte');
      takeCard(u.id, c.id, 1);
      const now = Date.now();
      return q.auctionById.get(Number(q.insertAuction.run(u.id, c.id, p, now + h * 3_600_000, now).lastInsertRowid));
    });
    console.log(`Enchère ${a.id} : ${u.name} vend ${c.name} (départ ${p}, ${h} h)`);
    send(res, 200, auctionOut(a, u.id));
  },

  'POST /api/auctions/bid': async (req, res) => {
    const u = requireUser(req);
    const body = await readJson(req);
    const amount = Number(body.amount);
    const r = tx(() => {
      const a = q.auctionById.get(Number(body.id));
      if (!a) throw new HttpError(404, 'Enchère introuvable');
      if (a.status !== 'open' || a.ends_at <= Date.now()) throw new HttpError(409, 'Cette enchère est terminée');
      if (a.seller_id === u.id) throw new HttpError(400, 'Tu ne peux pas enchérir sur ta propre vente');
      if (a.top_bidder === u.id) throw new HttpError(400, 'Tu as déjà la meilleure offre');
      const min = minBid(a);
      if (!Number.isInteger(amount) || amount < min) throw new HttpError(400, `Offre minimum : ${min.toLocaleString('fr-FR')} Poképièces`);
      if (amount > 10_000_000) throw new HttpError(400, 'Offre trop grande');
      changeCoins(u.id, -amount, `enchere:${a.id}`, 'pp'); // refusé si pas assez de Poképièces
      if (a.top_bidder) changeCoins(a.top_bidder, a.top_bid, `enchere:${a.id}:remboursement`, 'pp');
      const now = Date.now();
      const endsAt = Math.max(a.ends_at, now + AUCTION.snipeMs); // offre de dernière minute : on prolonge
      q.auctionBid.run(amount, u.id, endsAt, a.id);
      q.insertBid.run(a.id, u.id, amount, now);
      return { prev: a.top_bidder, prevBid: a.top_bid, a: q.auctionById.get(a.id) };
    });
    notify(u.id);
    if (r.prev) {
      notify(r.prev);
      const c = CARD.get(r.a.card_id);
      dmUser(r.prev, `🔨 **${u.name}** a fait une meilleure offre que toi sur **${c?.name}** : ${amount.toLocaleString('fr-FR')} Poképièces. Tes ${r.prevBid.toLocaleString('fr-FR')} Poképièces t'ont été rendues.`, cardEmbed(c, `🔨 ${c?.name}`, 0xff7a1a));
    }
    send(res, 200, { auction: auctionOut(r.a, u.id), pokepieces: q.userById.get(u.id).pokepieces });
  },

  // Retirer sa vente (seulement tant que personne n'a enchéri)
  'POST /api/auctions/cancel': async (req, res) => {
    const u = requireUser(req);
    const { id } = await readJson(req);
    tx(() => {
      const a = q.auctionById.get(Number(id));
      if (!a || a.seller_id !== u.id) throw new HttpError(404, 'Enchère introuvable');
      if (a.status !== 'open') throw new HttpError(409, 'Cette enchère est terminée');
      if (a.bids > 0) throw new HttpError(400, 'Quelqu\'un a déjà enchéri : la vente ne peut plus être retirée');
      q.auctionClose.run('cancelled', Date.now(), a.id);
      giveCard(u.id, a.card_id, 1);
    });
    send(res, 200, { ok: true });
  },

  // --- Événements (admin) ---
  'GET /api/admin/events': (req, res) => {
    requireAdmin(req);
    send(res, 200, { kinds: EVENT_KINDS, events: q.eventsRecent.all().map(eventOut) });
  },

  'POST /api/admin/events': async (req, res) => {
    const admin = requireAdmin(req);
    const body = await readJson(req);
    const kind = EVENT_KINDS[body.kind] ? body.kind : null;
    if (!kind) throw new HttpError(400, 'Type d\'événement inconnu');
    const hours = Number(body.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new HttpError(400, 'Durée : entre 1 et 168 heures');
    let setId = null;
    if (body.setId === 'random') {
      const list = catalog.sets.filter(s => s.serie !== 'tcgp' || kind === 'promo');
      setId = list[crypto.randomInt(list.length)].id;
    } else if (body.setId) {
      if (!SET.has(body.setId)) throw new HttpError(400, 'Extension inconnue');
      setId = body.setId;
    }
    if (activeEvents().some(e => e.kind === kind)) throw new HttpError(400, `Un événement « ${EVENT_KINDS[kind].label} » est déjà en cours`);
    const now = Date.now(), ends = now + hours * 3_600_000;
    const id = Number(q.insertEvent.run(kind, setId, now, ends, admin.id, now).lastInsertRowid);
    eventCache.at = 0;
    q.insertAdminLog.run(admin.id, admin.id, 0, 0, `événement : ${EVENT_KINDS[kind].label}${setId ? ` (${SET.get(setId).name})` : ''}, ${hours} h`, now);
    const k = EVENT_KINDS[kind];
    if (body.announce !== false) {
      discordPost({
        content: `${k.emoji} **${k.label} sur HoloClub !** ${k.desc} ${setId ? `sur **${SET.get(setId).name}**` : 'sur toutes les extensions'}, jusqu'à ${parisDate(ends)}.`,
        allowed_mentions: { parse: [] },
      });
    }
    send(res, 200, eventOut(q.eventsRecent.all().find(e => e.id === id)));
  },

  'POST /api/admin/events/end': async (req, res) => {
    const admin = requireAdmin(req);
    const { id } = await readJson(req);
    if (q.endEvent.run(Date.now(), Number(id), Date.now()).changes !== 1) throw new HttpError(400, 'Événement déjà terminé');
    eventCache.at = 0;
    q.insertAdminLog.run(admin.id, admin.id, 0, 0, `événement ${id} arrêté`, Date.now());
    send(res, 200, { ok: true });
  },

  'GET /api/leaderboard': (req, res) => {
    // Avec Lecaz, le classement des riches est celui du casino (/classement sur Discord)
    const luck = q.allUsers.all().map(r => ({ ...r, ...luckOf(r.id) }))
      .filter(r => r.packs >= LUCK_MIN_PACKS && r.luck !== null).sort((a, b) => b.luck - a.luck);
    send(res, 200, { coins: LECAZ ? null : q.topCoins.all(), cards: q.topCards.all(), luck, luckMin: LUCK_MIN_PACKS, ...boards(),
      weekEndsIn: parisMidnight(addDays(weekStartKey(), 7)) - Date.now() });
  },

  'GET /api/feed': (req, res) => {
    send(res, 200, q.feed.all().map(r => {
      const c = CARD.get(r.card_id);
      return c ? { ...cardOut(c), by: r.name, byId: r.uid, at: r.created_at } : null;
    }).filter(Boolean));
  },

  'GET /api/events': (req, res) => {
    const u = requireUser(req);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ pokepieces: u.pokepieces, ...(LECAZ ? {} : { coins: u.coins }) })}\n\n`);
    if (!listeners.has(u.id)) listeners.set(u.id, new Set());
    listeners.get(u.id).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); listeners.get(u.id)?.delete(res); });
  },

  // --- API du bot Discord (Authorization: Bearer BOT_SECRET) ---
  'GET /api/bot/user': (req, res, url) => {
    requireBot(req);
    const id = url.searchParams.get('discordId');
    const u = /^\d{5,25}$/.test(id || '') ? q.userByDiscord.get(id) : null;
    send(res, 200, u ? { linked: true, ...publicUser(u) } : { linked: false });
  },

  // Crée le compte si besoin (premier passage sur le casino) et renvoie les soldes
  'POST /api/bot/account': async (req, res) => {
    requireBot(req);
    const u = botAccount(await readJson(req));
    send(res, 200, { linked: true, ...publicUser(u) });
  },

  'POST /api/bot/debit': async (req, res) => {
    requireBot(req);
    const body = await readJson(req);
    const u = botAccount(body);
    const amount = amountOf(body);
    tx(() => changeCoins(u.id, -amount, `casino:${String(body.reason || 'mise').slice(0, 40)}`));
    notify(u.id);
    send(res, 200, { coins: q.userById.get(u.id).coins });
  },

  'POST /api/bot/credit': async (req, res) => {
    requireBot(req);
    const body = await readJson(req);
    const u = botUser(body.discordId);
    const amount = amountOf(body);
    tx(() => changeCoins(u.id, amount, `casino:${String(body.reason || 'gain').slice(0, 40)}`));
    notify(u.id);
    send(res, 200, { coins: q.userById.get(u.id).coins });
  },

  'POST /api/bot/daily': async (req, res) => {
    requireBot(req);
    const body = await readJson(req);
    const u = botAccount(body);
    const after = claimDaily(u.id, 'casino');
    notify(u.id);
    send(res, 200, { gained: DAILY_COINS, ...publicUser(after) });
  },

  'GET /api/bot/leaderboard': (req, res) => {
    requireBot(req);
    send(res, 200, { coins: q.topCoins.all() });
  },
};

// ---------- Fichiers statiques ----------
const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Interdit');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      // Application d'une seule page : on renvoie index.html
      return fs.createReadStream(path.join(PUBLIC_DIR, 'index.html'))
        .on('open', () => res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' })).pipe(res);
    }
    // La page elle-même n'est jamais gardée en cache : les joueurs ont toujours la dernière version
    const cache = file.endsWith('.html') ? 'no-cache' : 'public, max-age=300';
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': cache });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  const handler = routes[`${req.method} ${url.pathname}`];
  try {
    if (handler) return await handler(req, res, url);
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) return serveStatic(req, res, url);
    send(res, 404, { error: 'Introuvable' });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Erreur serveur' });
  }
});

setInterval(() => {
  q.purgeSessions.run(Date.now());
  for (const [s, exp] of oauthStates) if (exp < Date.now()) oauthStates.delete(s);
}, 3_600_000).unref();

server.listen(PORT, () => {
  console.log(`HoloClub en ligne sur ${PUBLIC_URL} (port ${PORT})${DEV_LOGIN ? ' — connexion de test active' : ''}`);
});
