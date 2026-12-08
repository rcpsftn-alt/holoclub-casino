// Progression des joueurs : série de connexion, missions, succès, pity, booster doré et booster du jour.
// Tout se règle ici (récompenses, objectifs). Récompense = { pp: Poképièces, free: boosters gratuits, gold: boosters dorés }.

// Pity : au bout de PITY_MAX boosters sans hyper rare (ou mieux), le suivant en contient une à coup sûr.
export const PITY_MAX = 250;
// Ordre de repli si l'extension n'a pas d'hyper rare : on donne la meilleure rareté disponible.
// Jamais de Mew RGB : il ne sort qu'au vrai tirage (1 booster sur 4 000).
export const PITY_CLASSES = ['HR', 'SIR', 'UR', 'IR', 'SH', 'H1', 'RH', 'R'];
export const PITY_RESET = new Set(['HR', 'RGB']); // tirer une de ces raretés remet le compteur à zéro

// Booster doré : dernière carte Ultra rare ou mieux, garantie
export const GOLD_LAST_SLOT = { UR: 50, IR: 30, SIR: 12, HR: 6, SH: 2 };

// God pack : 1 booster sur 2 000 ne contient que des holos ou mieux, avec une très grosse carte à la fin
// (poids simples ici : pas de taux fixe 1/400 pour les hyper rares dans un god pack)
export const GOD_PACK_ONE_IN = 2000;
export const GOD_SLOT = { IR: 40, UR: 30, SH: 12, H1: 10, SIR: 6, HR: 2 };
export const GOD_LAST_SLOT = { SIR: 55, HR: 30, UR: 15 };
export const GOD_FALLBACK = ['SIR', 'HR', 'UR', 'IR', 'SH', 'H1', 'RH', 'PIKA', 'R', 'U', 'C'];

// Chasse de la semaine : une carte tirée au sort chaque lundi, le premier qui l'obtient gagne la prime
export const HUNT_REWARD = { pp: 2000, gold: 1 };
export const HUNT_CLASSES = ['UR', 'IR', 'SH'];
export const HUNT_ODDS = [1 / 900, 1 / 120]; // chance de l'avoir dans un booster : ni introuvable, ni trop facile

// Indice de chance : grosses cartes obtenues / attendues (boosters payés ou gratuits, pas les dorés ni celui du jour)
export const LUCK_MIN_PACKS = 30;
export const GOLD_FALLBACK = ['UR', 'IR', 'SIR', 'HR', 'SH', 'H1', 'RH', 'R'];

// Série de connexion : 7 jours, la récompense grandit, le 7e jour donne un booster doré
export const STREAK_REWARDS = [
  { pp: 30 }, { pp: 40 }, { pp: 50 }, { pp: 60 }, { pp: 80 }, { pp: 100 }, { pp: 100, gold: 1 },
];

// Missions du jour (remises à zéro à minuit, heure de Paris) et de la semaine (le lundi)
// metric : packs (boosters ouverts), holo (holo ou mieux tirées), ultra (ultra rare ou mieux tirées),
//          trades (échanges réussis), social (cartes ajoutées à la wishlist + échanges proposés)
export const DAILY_MISSIONS = [
  { key: 'd_open3', label: 'Ouvre 3 boosters', metric: 'packs', goal: 3, reward: { pp: 50 } },
  { key: 'd_holo', label: 'Tire une holo ou mieux', metric: 'holo', goal: 1, reward: { pp: 50 } },
  { key: 'd_social', label: 'Ajoute une carte à ta wishlist ou propose un échange', metric: 'social', goal: 1, reward: { pp: 30 } },
];
export const DAILY_BONUS = { key: 'd_all', label: 'Les 3 missions du jour réclamées', reward: { free: 2 } };
export const WEEKLY_MISSIONS = [
  { key: 'w_open50', label: 'Ouvre 50 boosters', metric: 'packs', goal: 50, reward: { pp: 300 } },
  { key: 'w_ultra3', label: 'Tire 3 Ultra rares ou mieux', metric: 'ultra', goal: 3, reward: { pp: 300 } },
  { key: 'w_trade', label: 'Réussis un échange', metric: 'trades', goal: 1, reward: { pp: 200 } },
];
export const WEEKLY_BONUS = { key: 'w_all', label: 'Les 3 missions de la semaine réclamées', reward: { gold: 1, free: 5 } };

// Succès (une seule fois). metric : packs, distinct (cartes différentes), ultra/sir/hr/rgb (au moins une tirée),
// sets (extensions complètes), trades, showcase (cartes en vitrine), wishlist
export const ACHIEVEMENTS = [
  { key: 'a_packs10', label: 'Premiers pas', desc: 'Ouvrir 10 boosters', metric: 'packs', goal: 10, reward: { pp: 50 } },
  { key: 'a_packs100', label: 'Habitué', desc: 'Ouvrir 100 boosters', metric: 'packs', goal: 100, reward: { pp: 300 } },
  { key: 'a_packs1000', label: 'Accro', desc: 'Ouvrir 1 000 boosters', metric: 'packs', goal: 1000, reward: { pp: 1500, gold: 1 } },
  { key: 'a_packs5000', label: 'Va donc jouer dehors', desc: 'Ouvrir 5 000 boosters', metric: 'packs', goal: 5000, reward: { pp: 5000, gold: 3 } },
  { key: 'a_dist50', label: 'Collectionneur', desc: 'Posséder 50 cartes différentes', metric: 'distinct', goal: 50, reward: { pp: 50 } },
  { key: 'a_dist250', label: 'Archiviste', desc: 'Posséder 250 cartes différentes', metric: 'distinct', goal: 250, reward: { pp: 250 } },
  { key: 'a_dist1000', label: 'Encyclopédiste', desc: 'Posséder 1 000 cartes différentes', metric: 'distinct', goal: 1000, reward: { pp: 1000, gold: 1 } },
  { key: 'a_dist5000', label: 'Professeur Chen', desc: 'Posséder 5 000 cartes différentes', metric: 'distinct', goal: 5000, reward: { pp: 4000, gold: 2 } },
  { key: 'a_ultra', label: 'Ultra !', desc: 'Tirer une première Ultra rare ou mieux', metric: 'ultra', goal: 1, reward: { pp: 100 } },
  { key: 'a_sir', label: 'Œuvre d\'art', desc: 'Tirer une Illustration spéciale rare', metric: 'sir', goal: 1, reward: { pp: 300 } },
  { key: 'a_hr', label: 'Tout en or', desc: 'Tirer une hyper rare', metric: 'hr', goal: 1, reward: { pp: 500 } },
  { key: 'a_rgb', label: 'Arc-en-ciel', desc: 'Tirer un Mew RGB', metric: 'rgb', goal: 1, reward: { pp: 2000, gold: 1 } },
  { key: 'a_set1', label: 'Premier classeur', desc: 'Compléter une extension', metric: 'sets', goal: 1, reward: { pp: 1000, gold: 1 } },
  { key: 'a_set5', label: 'Conservateur', desc: 'Compléter 5 extensions', metric: 'sets', goal: 5, reward: { pp: 5000, gold: 3 } },
  { key: 'a_trade1', label: 'Poignée de main', desc: 'Réussir un échange', metric: 'trades', goal: 1, reward: { pp: 100 } },
  { key: 'a_trade10', label: 'Négociateur', desc: 'Réussir 10 échanges', metric: 'trades', goal: 10, reward: { pp: 500 } },
  { key: 'a_showcase', label: 'Exposition', desc: 'Remplir sa vitrine (6 cartes)', metric: 'showcase', goal: 6, reward: { pp: 100 } },
  { key: 'a_wish5', label: 'Liste au Père Noël', desc: 'Mettre 5 cartes dans sa wishlist', metric: 'wishlist', goal: 5, reward: { pp: 50 } },
];

// Booster du jour : 5 cartes d'un seul Pokémon, prises dans toutes les extensions. Gratuit une fois par jour.
// Les 4 premières plutôt communes, la dernière holo ou mieux.
export const THEME_SIZE = 5;
export const THEME_SLOTS = [
  ...Array.from({ length: 4 }, () => ({ C: 50, U: 30, R: 15, RH: 5 })),
  // RGB : un Mew RGB, seulement les jours où le Pokémon du jour est Mew (taux fixe 1 sur 4 000, voir FIXED_CHANCE)
  { RH: 30, H1: 30, PIKA: 10, UR: 14, IR: 10, SIR: 4, SH: 1, HR: 1, RGB: 1 },
];
export const THEME_MIN_CARDS = 15;
export const THEME_POKEMON = [
  'Pikachu', 'Dracaufeu', 'Mewtwo', 'Mew', 'Évoli', 'Ectoplasma', 'Lucario', 'Dracolosse', 'Léviator', 'Ronflex',
  'Florizarre', 'Tortank', 'Salamèche', 'Bulbizarre', 'Carapuce', 'Rayquaza', 'Lugia', 'Ho-Oh', 'Gardevoir', 'Noctali',
  'Mentali', 'Aquali', 'Pyroli', 'Voltali', 'Phyllali', 'Givrali', 'Nymphali', 'Lokhlass', 'Arcanin', 'Absol',
  'Métamorph', 'Magicarpe', 'Psykokwak', 'Tyranocif', 'Carchacrok', 'Amphinobi', 'Zoroark', 'Sulfura', 'Électhor', 'Artikodin',
  'Raichu', 'Goupix', 'Feunard', 'Rondoudou', 'Ronflex', 'Togekiss', 'Darkrai', 'Giratina', 'Arceus', 'Groudon',
  'Kyogre', 'Dialga', 'Palkia', 'Zekrom', 'Reshiram', 'Celebi', 'Jirachi', 'Deoxys', 'Suicune', 'Entei', 'Raikou',
  'Metalosse', 'Démolosse', 'Cizayox', 'Scarabrute', 'Galeking', 'Mimiqui', 'Sinistrail', 'Miaouss', 'Grodoudou',
];

// Récompenses de complétion d'une extension, par palier (part des cartes possédées). Les Poképièces sont
// proportionnelles au nombre de cartes de l'extension (arrondies à la dizaine, 50 au moins).
export const SET_MILESTONES = [
  { pct: 50, ppPerCard: 2, label: 'Moitié' },
  { pct: 75, ppPerCard: 3, free: 3, label: 'Trois quarts' },
  { pct: 100, ppPerCard: 8, gold: 2, label: 'Complète' },
];
export function setMilestoneReward(m, total) {
  return { pp: Math.max(50, Math.round(m.ppPerCard * total / 10) * 10), ...(m.free ? { free: m.free } : {}), ...(m.gold ? { gold: m.gold } : {}) };
}

// Enchères entre joueurs (en Poképièces). La carte est mise de côté pendant la vente, chaque offre est débitée tout de suite
// (l'offre précédente est remboursée). Une offre dans les dernières minutes prolonge la vente (pas de vol à la dernière seconde).
export const AUCTION = {
  durations: [1, 6, 24, 48],   // heures
  maxOpen: 5,                  // ventes en cours par joueur
  minPrice: 1, maxPrice: 1_000_000,
  stepPct: 5,                  // une offre dépasse la précédente d'au moins 5 % (1 Poképièce au moins)
  feePct: 5,                   // part retenue sur la vente
  snipeMs: 2 * 60_000,         // une offre à moins de 2 min de la fin repousse la fin à 2 min
};

// Événements temporaires lancés par un admin (sur toutes les extensions ou une seule)
//  - holo : 1 booster sur 3 contient une holo en plus (juste avant la dernière carte)
//  - promo : boosters payés en Poképièces moins chers (pas plus bas : ouvrir puis revendre ne doit jamais rapporter)
export const EVENT_KINDS = {
  holo: { label: 'Week-end holo', emoji: '✨', desc: '1 booster sur 3 contient une holo en plus' },
  promo: { label: 'Promo boosters', emoji: '🏷️', desc: 'Boosters à -30 %' },
};
export const EVENT_HOLO_ONE_IN = 3;
export const EVENT_HOLO_SLOT = { RH: 55, H1: 45 };
export const EVENT_HOLO_FALLBACK = ['RH', 'H1', 'R', 'U', 'C'];
export const EVENT_PROMO = 0.7;
