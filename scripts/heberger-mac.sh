#!/bin/bash
# Héberge HoloClub sur ce Mac : tunnel Cloudflare (adresse publique en https) + site + bot.
# Usage : ./scripts/heberger-mac.sh   (Ctrl+C pour tout arrêter)
#
# L'adresse gratuite xxx.trycloudflare.com change à chaque lancement :
# le script met à jour PUBLIC_URL dans .env, et il faut ajouter la nouvelle
# adresse de retour dans le portail Discord (OAuth2 > Redirects).
set -u
cd "$(dirname "$0")/.."
ROOT=$PWD
CF=${CLOUDFLARED:-$HOME/.local/bin/cloudflared}
LOGS=$ROOT/logs
mkdir -p "$LOGS"
PORT=$(grep -E '^PORT=' .env | cut -d= -f2)
PORT=${PORT:-3000}

if grep -qE '^DEV_LOGIN=1' .env; then
  echo "Refusé : DEV_LOGIN=1 permettrait à n'importe qui de se connecter sous n'importe quel compte. Mets DEV_LOGIN=0 dans .env."
  exit 1
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Le port $PORT est déjà utilisé (un autre serveur HoloClub tourne ?). Arrête-le d'abord."
  exit 1
fi

pids=()
stop_all() {
  trap - EXIT INT TERM
  echo "Arrêt de HoloClub…"
  kill "${pids[@]}" 2>/dev/null
  wait 2>/dev/null
  # Sans exit, la boucle de surveillance continuait et relançait un site orphelin
  exit 0
}
trap stop_all EXIT INT TERM

# 1. Tunnel Cloudflare (relancé avec une nouvelle adresse si Cloudflare le supprime, ex. après une veille)
TUNNEL_PID=""
start_tunnel() {
  : > "$LOGS/tunnel.log"
  "$CF" tunnel --no-autoupdate --url "http://localhost:$PORT" >> "$LOGS/tunnel.log" 2>&1 &
  TUNNEL_PID=$!
  pids+=($TUNNEL_PID)
  URL=""
  for _ in $(seq 60); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1)
    [ -n "$URL" ] && break
    sleep 1
  done
  [ -z "$URL" ] && return 1
  sed -i '' -E "s#^PUBLIC_URL=.*#PUBLIC_URL=$URL#" .env
  echo "$URL" > "$LOGS/adresse.txt"
  # Met à jour l'adresse fixe (GitHub Pages) : les joueurs gardent toujours le même lien
  ./scripts/publier-adresse.sh "$URL" >> "$LOGS/adresse-fixe.log" 2>&1 &
}
watch=()
if ! start_tunnel; then echo "Le tunnel n'a pas donné d'adresse (voir logs/tunnel.log)."; exit 1; fi

# 2. Site (relancé automatiquement s'il s'arrête : l'adresse du tunnel ne change pas)
start_site() { (cd site && exec node server.js) >> "$LOGS/site.log" 2>&1 & SITE_PID=$!; pids+=($SITE_PID); }
start_site

# 3. Bot HoloClub (seulement si le token est rempli et que le casino n'est pas le bot Lecaz)
if grep -qE '^LECAZ_URL=.+' .env; then
  # Le casino, c'est Lecaz : le bot HoloClub reste juste en ligne (pastille violette, statut), sans commandes
  if grep -qE '^DISCORD_TOKEN=.+' .env; then
    (cd bot && exec node presence.js) >> "$LOGS/bot.log" 2>&1 &
    pids+=($!)
    BOT="en ligne en vitrine (le casino est le bot Lecaz)"
  else
    BOT="non lancé (DISCORD_TOKEN vide dans .env)"
  fi
elif grep -qE '^DISCORD_TOKEN=.+' .env; then
  (cd bot && exec node bot.js) >> "$LOGS/bot.log" 2>&1 &
  pids+=($!)
  watch+=($!)
  BOT="lancé"
else
  BOT="non lancé (DISCORD_TOKEN vide dans .env)"
fi

# 4. Empêche le Mac de se mettre en veille tant que HoloClub tourne
caffeinate -i -w $$ &
pids+=($!)

echo ""
echo "HoloClub est en ligne : $URL"
if grep -qE '^OAUTH_REDIRECT_URI=.+' .env; then
  echo "Lien fixe pour les joueurs : $(grep -E '^OAUTH_REDIRECT_URI=' .env | cut -d= -f2 | sed 's#callback.html##')"
else
  echo "À ajouter dans Discord (OAuth2 > Redirects) : $URL/auth/callback"
fi
echo "Bot : $BOT"
echo "Journaux : $LOGS"
echo ""

# Le site est relancé s'il s'arrête (mise à jour du code : pkill -f "node server.js").
# Le tunnel est vérifié chaque minute : 3 échecs de suite (tunnel supprimé, veille…) = nouveau tunnel.
# Si le bot s'arrête, on arrête tout (pour ne pas rester à moitié en ligne).
restart_tunnel() {
  echo "$(date '+%H:%M:%S') Tunnel injoignable, relance avec une nouvelle adresse…"
  kill "$TUNNEL_PID" 2>/dev/null
  wait "$TUNNEL_PID" 2>/dev/null
  until start_tunnel; do
    echo "$(date '+%H:%M:%S') Pas d'adresse, nouvel essai dans 30 s"
    kill "$TUNNEL_PID" 2>/dev/null
    sleep 30
  done
  # Le site lit PUBLIC_URL au démarrage : on le relance (la boucle ci-dessous s'en charge)
  kill "$SITE_PID" 2>/dev/null
  echo "$(date '+%H:%M:%S') Nouvelle adresse : $URL"
  fails=0
}
fails=0
tick=0
while true; do
  if ! kill -0 "$SITE_PID" 2>/dev/null; then
    echo "$(date '+%H:%M:%S') Site arrêté, relance…"
    sleep 1
    start_site
  fi
  tick=$((tick + 1))
  if [ $((tick % 20)) -eq 0 ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$URL/" 2>/dev/null)
    if [ "$code" = "200" ]; then fails=0; else fails=$((fails + 1)); fi
    if ! kill -0 "$TUNNEL_PID" 2>/dev/null || [ "$fails" -ge 3 ]; then restart_tunnel; fi
  fi
  for p in "${watch[@]+"${watch[@]}"}"; do
    if ! kill -0 "$p" 2>/dev/null; then
      echo "Le bot s'est arrêté (voir $LOGS)."
      exit 1
    fi
  done
  sleep 3
done
