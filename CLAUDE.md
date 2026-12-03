# HoloClub Casino — contexte pour Claude Code

Projet de Léo : un bot casino Discord et un site d'ouverture de boosters Pokémon, avec deux monnaies virtuelles :
CasinoCoins (colonne `users.coins`, casino) et Poképièces (colonne `users.pokepieces`, boosters).
Conversion uniquement CasinoCoins → Poképièces (`POST /api/convert`, taux dans `economy.js`).
Réponds en français.

## Architecture
- `site/` : Node 22.13+, **zéro dépendance npm** (node:http, node:sqlite, node:crypto). Garder ce choix.
  - `server.js` : seule source de vérité des deux monnaies et des cartes. Base `site/data/holoclub.db` (tables users, sessions, owned, ledger, pulls).
  - `economy.js` : prix et taux des boosters, deux dailies, taux de conversion, valeurs de revente, paliers de rareté C/U/R/H/X.
  - `public/` : front en JS natif (app.js, style.css), mobile d'abord, PWA.
  - `scripts/build-cards.js` télécharge les cartes FR depuis l'API TCGdex vers `data/cards.json` ; `scripts/demo-cards.js` fait un faux catalogue sans images.
- `bot/` : discord.js v14. Ne stocke rien : appelle `/api/bot/*` du site avec `Authorization: Bearer BOT_SECRET`.
  Le bot envoie `{ discordId, name, avatar }` : le site crée le compte au premier passage (pas besoin d'aller sur le site pour jouer).
  - `games.js` : logique pure des jeux (testable sans Discord). Retour joueur visé : environ 94 à 97 %.
  - Flux d'une partie : débit de la mise → jeu → crédit du gain.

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
- Testé : API du site, débits refusés si solde insuffisant, solde en direct (SSE), tous les jeux avec de faux appels Discord, interface (captures mobile et desktop).
- Pas encore testé : vraie connexion OAuth Discord, bot sur un vrai serveur, téléchargement TCGdex réel.
- Idées suivantes : échanges et enchères entre joueurs, annonces des grosses cartes via webhook (déjà prévu avec DISCORD_WEBHOOK_URL), déploiement sur le VPS de Léo.
