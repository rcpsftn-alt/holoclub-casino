#!/bin/bash
# Lance HoloClub (site + bot vitrine) et le bot casino Lecaz dans un serveur Pterodactyl
# (egg « HoloClub », image ghcr.io/parkervcp/yolks:python_3.14). Commande de démarrage : bash holoclub/scripts/heberger-ptero.sh
#
# Dossiers du serveur (/home/container) :
#   holoclub/    ce dépôt + .env (DEV_LOGIN=0, LECAZ_URL=http://127.0.0.1:8788, GITHUB_TOKEN pour l'adresse fixe)
#   lecaz/       casino_bot de Lecaz + son .env (WEB_GIT_PUSH=0) + casino.db
#   tools/       Node, cloudflared, venv Python (installés tout seuls au premier lancement)
#   logs/        site.log, bot.log, lecaz.log, tunnel.log
#   sauvegardes/ copie des deux bases chaque nuit à 4 h 30 (heure de Paris), gardée 14 jours
#
# Le site web de Lecaz n'existe plus : cloudflared est rangé hors de sa vue, donc Lecaz n'ouvre pas de tunnel.
# Son API web et le lien HoloClub (8788) n'écoutent qu'en local, dans ce conteneur.
# HTTPS : tunnel Cloudflare gratuit (adresse qui change à chaque lancement), publiée dans adresse.json
# (GitHub Pages) pour que le lien fixe https://rcpsftn-alt.github.io/holoclub/ marche toujours.
#
# Console du panel : « status », « adresse », « sauvegarde », « stop ».
set -u
H=${PTERO_HOME:-/home/container}
ROOT=$H/holoclub
LECAZ=$H/lecaz
T=$H/tools
LOGS=$H/logs
BK=$H/sauvegardes
NODE_V=v22.23.5
mkdir -p "$T" "$LOGS" "$BK"
cd "$ROOT" || { echo "Dossier $ROOT introuvable"; exit 1; }

log() { echo "[$(TZ=Europe/Paris date '+%d/%m %H:%M:%S')] $*"; }

if [ ! -f .env ]; then log "Il manque holoclub/.env"; exit 1; fi
if grep -qE '^DEV_LOGIN=1' .env; then
  log "Refusé : DEV_LOGIN=1 permettrait à n'importe qui de se connecter sous n'importe quel compte. Mets DEV_LOGIN=0 dans holoclub/.env."
  exit 1
fi
PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-3000}

# ---------- 0. Outils (installés une fois, réinstallés si la version change) ----------
if [ ! -x "$T/node/bin/node" ] || [ "$("$T/node/bin/node" --version 2>/dev/null)" != "$NODE_V" ]; then
  log "Installation de Node $NODE_V…"
  rm -rf "$T/node" "$T/node-$NODE_V-linux-x64"
  curl -fsSL "https://nodejs.org/dist/$NODE_V/node-$NODE_V-linux-x64.tar.gz" | tar xz -C "$T" \
    && mv "$T/node-$NODE_V-linux-x64" "$T/node" || { log "Échec de l'installation de Node"; exit 1; }
fi
export PATH="$T/node/bin:$PATH"

# Hors du PATH et hors de lecaz/bin : Lecaz ne le trouve pas, donc il n'ouvre pas son propre tunnel
CF=$T/cf/cloudflared
if [ ! -x "$CF" ]; then
  log "Installation de cloudflared…"
  mkdir -p "$T/cf"
  curl -fsSL -o "$CF.tmp" https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    && chmod +x "$CF.tmp" && mv "$CF.tmp" "$CF" || { log "Échec de l'installation de cloudflared"; exit 1; }
fi

if [ -d "$LECAZ" ]; then
  [ -x "$T/venv/bin/python" ] || python -m venv "$T/venv" || { log "Échec du venv Python"; exit 1; }
  sum=$(md5sum "$LECAZ/requirements.txt" | cut -d' ' -f1)
  if [ "$(cat "$T/venv/.req" 2>/dev/null)" != "$sum" ]; then
    log "Installation des modules Python de Lecaz…"
    "$T/venv/bin/pip" install -q --disable-pip-version-check -r "$LECAZ/requirements.txt" \
      && echo "$sum" > "$T/venv/.req" || { log "Échec pip install"; exit 1; }
  fi
fi

sum=$(md5sum bot/package-lock.json | cut -d' ' -f1)
if [ ! -d bot/node_modules ] || [ "$(cat bot/node_modules/.lock-sum 2>/dev/null)" != "$sum" ]; then
  log "Installation des modules du bot vitrine (discord.js)…"
  (cd bot && npm_config_update_notifier=false npm ci --omit=dev --no-audit --no-fund --loglevel=error) \
    && echo "$sum" > bot/node_modules/.lock-sum || { log "Échec npm ci"; exit 1; }
fi

# ---------- Arrêt propre (bouton Stop = SIGINT, ou « stop » dans la console) ----------
declare -A PID=()
STOPPING=0
stop_all() {
  # Le panel peut envoyer le signal d'arrêt plusieurs fois : on l'ignore pendant l'arrêt
  # (remis par défaut, un second ^C interrompait l'arrêt et la boucle repartait)
  trap '' INT TERM
  [ $STOPPING = 1 ] && return
  STOPPING=1
  log "Arrêt de HoloClub et Lecaz…"
  for p in "${PID[@]}"; do kill -TERM "$p" 2>/dev/null; done
  for _ in $(seq 20); do
    alive=0; for p in "${PID[@]}"; do kill -0 "$p" 2>/dev/null && alive=1; done
    [ $alive = 0 ] && break; sleep 1
  done
  for p in "${PID[@]}"; do kill -KILL "$p" 2>/dev/null; done
  log "Arrêté."
  exit 0
}
trap stop_all INT TERM

# ---------- 1. Lecaz (casino Discord) ----------
start_lecaz() {
  [ -d "$LECAZ" ] || return 0
  (cd "$LECAZ" && exec "$T/venv/bin/python" -u bot.py) >> "$LOGS/lecaz.log" 2>&1 &
  PID[lecaz]=$!
}
start_lecaz
if [ -d "$LECAZ" ]; then
  # Le site débite les jetons via le lien local de Lecaz : on attend qu'il réponde (30 s max)
  for _ in $(seq 30); do
    curl -s -o /dev/null --max-time 2 http://127.0.0.1:8788/ && break
    sleep 1
  done
fi

# ---------- 2. Tunnel Cloudflare (HTTPS) ----------
URL=""
start_tunnel() {
  : > "$LOGS/tunnel.log"
  "$CF" tunnel --no-autoupdate --url "http://localhost:$PORT" >> "$LOGS/tunnel.log" 2>&1 &
  PID[tunnel]=$!
  URL=""
  for _ in $(seq 60); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/tunnel.log" | head -1)
    [ -n "$URL" ] && break
    sleep 1
  done
  [ -z "$URL" ] && return 1
  if grep -qE '^PUBLIC_URL=' .env; then sed -i -E "s#^PUBLIC_URL=.*#PUBLIC_URL=$URL#" .env; else echo "PUBLIC_URL=$URL" >> .env; fi
  echo "$URL" > "$LOGS/adresse.txt"
  ./scripts/publier-adresse.sh "$URL" >> "$LOGS/adresse-fixe.log" 2>&1 &
}
until start_tunnel; do
  log "Le tunnel n'a pas donné d'adresse, nouvel essai dans 30 s (voir logs/tunnel.log)"
  kill "${PID[tunnel]}" 2>/dev/null
  sleep 30
done

# ---------- 3. Site et bot vitrine ----------
start_site() {
  (cd site && NODE_ENV=production exec node --disable-warning=ExperimentalWarning server.js) >> "$LOGS/site.log" 2>&1 &
  PID[site]=$!
}
start_presence() {
  grep -qE '^DISCORD_TOKEN=.+' .env || return 0
  (cd bot && exec node presence.js) >> "$LOGS/bot.log" 2>&1 &
  PID[presence]=$!
}
start_site
start_presence

# ---------- Sauvegarde des deux bases (copie cohérente, même site en marche) ----------
backup() {
  local d; d=$(TZ=Europe/Paris date +%Y-%m-%d_%H%M)
  [ -f "$ROOT/site/data/holoclub.db" ] || { log "Pas encore de base HoloClub à sauvegarder"; return; }
  node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync(process.argv[1]).exec(\"VACUUM INTO '\"+process.argv[2]+\"'\")" \
    "$ROOT/site/data/holoclub.db" "$BK/holoclub-$d.db" 2>> "$LOGS/sauvegarde.log" \
    && log "Sauvegarde : sauvegardes/holoclub-$d.db" || log "Échec sauvegarde HoloClub (logs/sauvegarde.log)"
  if [ -f "$LECAZ/casino.db" ]; then
    "$T/venv/bin/python" -c "import sqlite3,sys;s=sqlite3.connect(sys.argv[1]);d=sqlite3.connect(sys.argv[2]);s.backup(d);d.close();s.close()" \
      "$LECAZ/casino.db" "$BK/lecaz-$d.db" 2>> "$LOGS/sauvegarde.log" \
      && log "Sauvegarde : sauvegardes/lecaz-$d.db" || log "Échec sauvegarde Lecaz (logs/sauvegarde.log)"
  fi
  find "$BK" -name '*.db' -mtime +14 -delete 2>/dev/null
}

status() {
  for k in lecaz site presence tunnel; do
    [ -n "${PID[$k]:-}" ] || continue
    if kill -0 "${PID[$k]}" 2>/dev/null; then log "$k : en marche"; else log "$k : arrêté"; fi
  done
  log "Adresse : $URL"
}

log "HoloClub en ligne : $URL"
log "Lien fixe : https://rcpsftn-alt.github.io/holoclub/"
[ -d "$LECAZ" ] && log "Lecaz : lancé (journal : logs/lecaz.log)"
log "Lancement terminé"

# ---------- Surveillance ----------
# Un service arrêté est relancé (au plus 5 fois en 10 min, sinon on attend).
# Le tunnel est testé chaque minute : 3 échecs de suite = nouveau tunnel (nouvelle adresse publiée, site relancé).
restart_tunnel() {
  [ $STOPPING = 1 ] && return
  log "Tunnel injoignable, relance avec une nouvelle adresse…"
  kill "${PID[tunnel]}" 2>/dev/null; wait "${PID[tunnel]}" 2>/dev/null
  until start_tunnel; do
    log "Pas d'adresse, nouvel essai dans 30 s"
    kill "${PID[tunnel]}" 2>/dev/null; sleep 30
  done
  kill "${PID[site]}" 2>/dev/null  # le site lit PUBLIC_URL au démarrage : la boucle le relance
  log "Nouvelle adresse : $URL"
  fails=0
}
declare -A RESTARTS=()
check() { # $1 = nom, $2 = fonction de lancement
  local p=${PID[$1]:-}
  [ -z "$p" ] && return
  kill -0 "$p" 2>/dev/null && return
  [ $STOPPING = 1 ] && return
  local now; now=$(date +%s)
  local recent=""; for t in ${RESTARTS[$1]:-}; do [ $((now - t)) -lt 600 ] && recent="$recent $t"; done
  if [ "$(echo $recent | wc -w)" -ge 5 ]; then return; fi
  log "$1 arrêté, relance… (voir logs/)"
  RESTARTS[$1]="$recent $now"
  $2
}
fails=0
tick=0
last_backup=""
while true; do
  [ $STOPPING = 1 ] && { log "Arrêté."; exit 0; }
  if read -r -t 3 cmd; then
    case "$cmd" in
      stop) stop_all ;;
      status) status ;;
      adresse) log "Adresse : $URL" ;;
      sauvegarde) backup ;;
      "") ;;
      *) log "Commandes : status, adresse, sauvegarde, stop" ;;
    esac
  else
    [ $? -le 128 ] && sleep 3  # pas de console (entrée fermée) : on attend quand même
  fi
  check lecaz start_lecaz
  check site start_site
  check presence start_presence
  tick=$((tick + 1))
  if [ $((tick % 20)) -eq 0 ]; then
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$URL/" 2>/dev/null)
    if [ "$code" = "200" ]; then fails=0; else fails=$((fails + 1)); fi
    if ! kill -0 "${PID[tunnel]}" 2>/dev/null || [ "$fails" -ge 3 ]; then restart_tunnel; fi
  fi
  today=$(TZ=Europe/Paris date +%Y-%m-%d)
  # Une minute après le lancement au plus tôt (le temps que le site ouvre sa base)
  if [ $tick -ge 20 ] && [ "$(TZ=Europe/Paris date +%H%M)" -ge 430 ] && [ "$last_backup" != "$today" ]; then
    ls "$BK"/holoclub-"$today"_* >/dev/null 2>&1 || backup  # pas deux fois le même jour (redémarrage)
    last_backup=$today
  fi
done
