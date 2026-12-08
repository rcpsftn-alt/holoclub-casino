#!/bin/bash
# Envoie le code du site sur le VPS Hetzner (alias SSH « holoclub », voir ~/.ssh/config) et relance le site.
# Ne touche ni à la base (site/data/holoclub.db), ni au .env du VPS, ni à Lecaz.
# Usage : ./scripts/deployer-vps.sh          (ajoute --cartes pour envoyer aussi data/cards.json)
set -eu
cd "$(dirname "$0")/.."
EXTRA=()
[ "${1:-}" = "--cartes" ] && EXTRA=(site/data/cards.json)
rsync -az --relative site/server.js site/economy.js site/progression.js site/package.json site/public site/scripts ${EXTRA[@]+"${EXTRA[@]}"} holoclub:/opt/holoclub/
ssh holoclub 'chown -R holo:holo /opt/holoclub && systemctl restart holoclub && sleep 3 && systemctl is-active holoclub'
echo "Déployé : https://5-222-92-80.sslip.io"
