# HoloClub Casino

Un casino sur Discord et un site pour ouvrir des boosters Pokémon, avec **deux monnaies** :

- **CasinoCoins** 🪙 : pour jouer au casino sur Discord.
- **Poképièces** 🔴 : pour ouvrir des boosters sur le site.
- On peut convertir des CasinoCoins en Poképièces (20 pour 1), **jamais dans l'autre sens**.

- **Discord** : `/slots`, `/blackjack`, `/roulette`, `/pileouface`, `/daily`, `/solde`, `/classement`, `/booster`
- **Site** : connexion avec Discord, ouverture animée des boosters, classeur, revente des doubles, conversion CasinoCoins → Poképièces, classement
- Les boosters ne s'ouvrent **que sur le site**. `/booster` renvoie juste un bouton vers le site.
- Quand tu gagnes au casino, le solde du site se met à jour en direct.

```
holoclub-casino/
├── .env.example        réglages (à copier en .env)
├── site/               le site (Node 22, zéro dépendance, SQLite intégré)
│   ├── server.js       API + base de données (c'est lui qui garde les coins)
│   ├── economy.js      prix des boosters, taux de rareté, daily, revente
│   ├── public/         l'interface
│   └── scripts/        téléchargement des cartes
└── bot/                le bot casino (discord.js)
    ├── bot.js          commandes et blackjack à boutons
    └── games.js        règles et gains des jeux
```

## 1. Créer l'application Discord

1. Va sur https://discord.com/developers/applications → **New Application**.
2. Onglet **OAuth2** : copie le **Client ID** et le **Client Secret**. Dans **Redirects**, ajoute `https://ton-site.fr/auth/callback` (ou `http://localhost:3000/auth/callback` pour tester).
3. Onglet **Bot** : **Reset Token** et copie le token.
4. Invite le bot : onglet **OAuth2 → URL Generator**, coche `bot` et `applications.commands`, puis ouvre l'URL générée.

## 2. Configurer

```bash
cp .env.example .env
# remplis .env, et génère la clé partagée :
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 3. Lancer le site

Node 22.13 ou plus récent.

```bash
cd site
npm run cards        # télécharge les 6 dernières extensions FR depuis TCGdex (quelques minutes)
# ou : node scripts/build-cards.js sv08 sv09     → extensions précises
# ou : npm run demo-cards                        → fausses cartes pour tester sans internet
npm start
```

## 4. Lancer le bot

```bash
cd bot
npm install
npm run deploy       # enregistre les commandes slash (à refaire si tu les modifies)
npm start
```

Pas besoin de passer par le site pour jouer : le compte se crée tout seul à la première commande du casino, avec 1 000 CasinoCoins et 400 Poképièces. Quand le joueur se connecte ensuite sur le site avec Discord, il retrouve le même compte (le lien se fait par son identifiant Discord).

## 5. Mettre sur ton VPS

Avec pm2 :

```bash
npm i -g pm2
pm2 start site/server.js --name holoclub-site --cwd site
pm2 start bot/bot.js --name holoclub-bot --cwd bot
pm2 save && pm2 startup
```

Mets le site derrière un HTTPS (Caddy est le plus simple) :

```
ton-site.fr {
    reverse_proxy localhost:3000
}
```

Le bot appelle le site en local (`SITE_URL=http://localhost:3000`). Ne mets jamais `BOT_SECRET` dans le code du front ou sur GitHub.

## Régler l'économie

Tout est dans `site/economy.js` et `bot/games.js` :

| Réglage | Valeur |
|---|---|
| CasinoCoins de départ | 1 000 |
| Poképièces de départ | 400 |
| Daily casino (`/daily` sur Discord) | 250 CasinoCoins, toutes les 20 h |
| Daily boosters (sur le site) | 200 Poképièces, toutes les 20 h |
| Boosters gratuits | 1 toutes les 10 min, stock de 20 max (`FREE_PACK_*` dans economy.js) |
| Conversion | 20 CasinoCoins = 1 Poképièce, minimum 20, sens unique |
| Booster | 200 Poképièces (120 pour les boosters spéciaux de 4-5 cartes) |
| Structure des boosters | Selon l'époque : 11 cartes (Wizards), 9 (EX), 10 (DP → Méga-Évolution, hit en dernier). Spéciaux : 30 ans (5 cartes, Pikachu garanti), Célébrations (4 cartes) |
| Taux | Dans `site/economy.js` (ERAS, SPECIAL) ; affichés au dos de chaque carte et dans le bouton % |
| Revente d'un double | 5 (commune) à 400 (hyper rare) Poképièces |
| Mise au casino | 10 à 5 000 (`MIN_BET` / `MAX_BET`) |

Retour joueur moyen, mesuré en simulation : slots 94 %, pile ou face 97,5 %, roulette 97,3 %, blackjack 94 à 99 % selon le jeu. La maison gagne un peu sur la durée, ce qui évite que la monnaie gonfle.

## Sécurité

- Les tirages de cartes et les résultats du casino sont calculés côté serveur, avec `crypto.randomInt`.
- Le site refuse tout débit qui ferait passer un solde sous zéro (dans une transaction SQLite).
- Chaque mouvement est écrit dans la table `ledger` avec sa monnaie (`cc` ou `pp`), pratique pour retrouver un bug ou une triche.
- La monnaie est 100 % virtuelle : n'ajoute ni achat de coins ni revente de cartes contre de l'argent réel.

## Pas encore testé

- La vraie connexion Discord (OAuth) et le bot sur un vrai serveur : la logique a été testée avec des faux appels Discord.
- Le téléchargement TCGdex : l'API n'était pas joignable depuis mon environnement de test. Le site a été testé avec les cartes de démo.
