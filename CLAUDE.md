# HoloClub Casino — contexte pour Claude Code

Projet de Léo : un bot casino Discord et un site d'ouverture de boosters Pokémon, avec deux monnaies virtuelles :
CasinoCoins (colonne `users.coins`, casino) et Poképièces (colonne `users.pokepieces`, boosters).
Conversion uniquement CasinoCoins → Poképièces (`POST /api/convert`, taux dans `economy.js`).
Réponds en français.

## Architecture
- `site/` : Node 22.13+, **zéro dépendance npm** (node:http, node:sqlite, node:crypto). Garder ce choix.
  - `server.js` : seule source de vérité des deux monnaies et des cartes. Base `site/data/holoclub.db` (tables users, sessions, owned, ledger, pulls).
  - `economy.js` : classes de rareté (C, U, R, RH, H1, UR, IR, SH, SIR, HR, PIKA), structure des boosters par époque (ERAS) et spéciaux (SPECIAL), tirage + calcul exact des chances, dailies, conversion, revente.
  - `scripts/build-cards.js` : toutes les extensions TCGdex à boosters (≈127), rareté via /rarities, image anglaise si la française manque.
  - `progression.js` : série de connexion, missions (jour/semaine), succès, pity (hyper rare garantie), booster doré, booster du jour (un seul Pokémon). Progression recalculée depuis `opens`, `trades`, `wishlist` ; récompenses notées dans `claims`.
  - God pack (1/2000, table `god_packs`), chasse de la semaine (table `hunts`, prime une seule fois), indice de chance (calculé depuis `opens`). Annonces par le bot dans `DISCORD_ANNOUNCE_CHANNEL` (aucune mention, pas de @everyone).
  - Social : profils publics, vitrine (`showcase`), wishlist, échanges (`trades`, tout revérifié à l'acceptation).
  - Enchères (`auctions`, `bids`) : carte retirée du classeur pendant la vente, offre débitée tout de suite (la précédente rendue), 5 % de frais, réglages `AUCTION` dans progression.js.
  - Paliers d'extension 50/75/100 % (`SET_MILESTONES`, notés dans `claims` : `set:<id>:<pct>`), classements (hits de la semaine, valeur du classeur, extensions complètes, trophées) et podium annoncé le lundi (table `announces`).
  - Événements lancés depuis l'Admin (`events`) : Week-end holo (1 booster sur 3 a une holo en plus) et Promo (-30 %, jamais moins). MP Discord du bot pour les échanges et enchères (coupables dans le profil).
  - `public/` : front en JS natif (app.js, style.css), mobile d'abord, PWA.
  - `scripts/demo-cards.js` fait un faux catalogue sans images.
- `bot/` : discord.js v14. Ne stocke rien : appelle `/api/bot/*` du site avec `Authorization: Bearer BOT_SECRET`.
  Le bot envoie `{ discordId, name, avatar }` : le site crée le compte au premier passage (pas besoin d'aller sur le site pour jouer).
  - `games.js` : logique pure des jeux (testable sans Discord). Retour joueur visé : environ 94 à 97 %.
  - Flux d'une partie : débit de la mise → jeu → crédit du gain.

## Casino Lecaz (mode actuel)
- Le casino utilisé est le bot Python **Lecaz** (autre projet, conversation « Bot Discord casino/gamble »), pas `bot/`.
- Ses jetons = les CasinoCoins. Le site les lit et les débite via `holoclub_link.py` de Lecaz
  (`127.0.0.1:8788`, jamais exposé par un tunnel, clé `LECAZ_SECRET` = `HOLOCLUB_SECRET` côté Lecaz).
- Conversion : débit Lecaz d'abord, puis crédit des Poképièces ; remboursement Lecaz si le crédit échoue.
- Sans `LECAZ_URL`/`LECAZ_SECRET`, le site retombe sur ses propres CasinoCoins (`users.coins`) et `bot/`.
- Hébergement actuel (depuis le 08/12/2026) : VPS Hetzner CPX02 (Helsinki, Ubuntu 26.04, 1 vCPU, 1 Go + 2 Go de swap), alias SSH `holoclub` (root, clé `~/.ssh/holoclub`).
  - Site : `/opt/holoclub` (service `holoclub`, port 3000), bot vitrine : service `holoclub-presence`, Lecaz : `/opt/lecaz/casino_bot` (service `lecaz`, API web 8787, lien 8788 en local uniquement). Tout tourne sous l'utilisateur `holo`.
  - Caddy (HTTPS automatique) : `https://5-222-92-80.sslip.io` → site, `https://lecaz.5-222-92-80.sslip.io` → API web de Lecaz. Pare-feu ufw + Hetzner : 22, 80, 443.
  - Liens fixes GitHub Pages : `rcpsftn-alt/holoclub` (adresse.json) et `rcpsftn-alt/lecaz` (config.json) pointent vers le VPS.
  - Mise à jour du code : `scripts/deployer-vps.sh` (`--cartes` pour data/cards.json). Sauvegarde des deux bases chaque nuit à 4 h 30 dans `/var/backups/holoclub` (14 jours).
  - Ne plus lancer `scripts/heberger-mac.sh` ni Lecaz sur le Mac (deux bots en même temps, bases qui divergent).

## Règles à respecter
- Les boosters s'ouvrent uniquement sur le site, jamais sur Discord.
- Tout tirage et tout calcul de coins se fait côté serveur (`crypto.randomInt`), jamais dans le navigateur.
- Chaque mouvement passe par `changeCoins(userId, delta, reason, 'cc' | 'pp')` dans une transaction et s'écrit dans `ledger` (colonne `currency`).
- Les Poképièces ne se reconvertissent jamais en CasinoCoins.
- Monnaie 100 % virtuelle : pas d'achat de coins ni de revente contre de l'argent réel.

## Lancer en local
```bash
cp .env.example .env          # mettre DEV_LOGIN=1 et un BOT_SECRET de 24+ caractères
cd site && npm run demo-cards && npm start
# connexion de test : http://localhost:3000/auth/dev?name=Leo
cd bot && npm install && npm run deploy && npm start
```

## État au 03/12/2026
- Testé : connexion OAuth Discord réelle (en local), téléchargement TCGdex réel (6 extensions), API du site, débits refusés si solde insuffisant, solde en direct (SSE), tous les jeux avec de faux appels Discord, interface (captures mobile et desktop).
- Pas encore testé : bot sur un vrai serveur Discord.
- Idées suivantes : échanges et enchères entre joueurs, annonces des grosses cartes via webhook (déjà prévu avec DISCORD_WEBHOOK_URL), déploiement sur le VPS de Léo.
