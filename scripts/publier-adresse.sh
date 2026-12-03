#!/bin/bash
# Publie l'adresse actuelle du site dans le dépôt GitHub Pages « holoclub » (adresse.json),
# pour que https://rcpsftn-alt.github.io/holoclub/ redirige toujours au bon endroit.
# Usage : ./scripts/publier-adresse.sh https://xxx.trycloudflare.com
# Réglable dans .env : PAGES_REPO (par défaut rcpsftn-alt/holoclub). Vide = désactivé.
set -u
URL=${1:?adresse manquante}
cd "$(dirname "$0")/.."
if grep -qE '^PAGES_REPO=' .env 2>/dev/null; then REPO=$(grep -E '^PAGES_REPO=' .env | cut -d= -f2); else REPO=rcpsftn-alt/holoclub; fi
[ -z "$REPO" ] && exit 0
GH=${GH:-$HOME/.local/bin/gh}
command -v "$GH" >/dev/null 2>&1 || GH=gh

BODY=$(printf '{\n  "url": "%s",\n  "updatedAt": "%s"\n}\n' "$URL" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
SHA=$("$GH" api "repos/$REPO/contents/adresse.json" --jq .sha 2>/dev/null)
for i in 1 2 3; do
  if "$GH" api -X PUT "repos/$REPO/contents/adresse.json" \
      -f message="Nouvelle adresse HoloClub" \
      -f content="$(printf '%s' "$BODY" | base64)" \
      ${SHA:+-f sha="$SHA"} --silent 2>/dev/null; then
    echo "Adresse fixe mise à jour : https://$(echo "$REPO" | cut -d/ -f1).github.io/$(echo "$REPO" | cut -d/ -f2)/ → $URL"
    exit 0
  fi
  sleep $((i * 3))
  SHA=$("$GH" api "repos/$REPO/contents/adresse.json" --jq .sha 2>/dev/null)
done
echo "Impossible de mettre à jour l'adresse fixe (gh connecté ? dépôt $REPO ?)."
exit 1
