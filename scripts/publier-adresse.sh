#!/bin/bash
# Publie l'adresse actuelle du site dans le dépôt GitHub Pages « holoclub » (adresse.json),
# pour que https://rcpsftn-alt.github.io/holoclub/ redirige toujours au bon endroit.
# Usage : ./scripts/publier-adresse.sh https://xxx.trycloudflare.com
# Réglable dans .env : PAGES_REPO (par défaut rcpsftn-alt/holoclub). Vide = désactivé.
# Avec GITHUB_TOKEN dans .env (jeton limité au dépôt PAGES_REPO, droit Contents en écriture), passe par curl
# au lieu de gh (serveur Pterodactyl, sans gh).
set -u
URL=${1:?adresse manquante}
cd "$(dirname "$0")/.."
if grep -qE '^PAGES_REPO=' .env 2>/dev/null; then REPO=$(grep -E '^PAGES_REPO=' .env | cut -d= -f2); else REPO=rcpsftn-alt/holoclub; fi
[ -z "$REPO" ] && exit 0
BODY=$(printf '{\n  "url": "%s",\n  "updatedAt": "%s"\n}\n' "$URL" "$(date -u +%Y-%m-%dT%H:%M:%SZ)")
TOKEN=$(grep -E '^GITHUB_TOKEN=' .env 2>/dev/null | cut -d= -f2-)

if [ -n "$TOKEN" ]; then
  API="https://api.github.com/repos/$REPO/contents/adresse.json"
  CONTENT=$(printf '%s' "$BODY" | base64 | tr -d '\n')
  for i in 1 2 3; do
    SHA=$(curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.github+json' "$API" 2>/dev/null \
      | grep -oE '"sha": *"[0-9a-f]+"' | head -1 | grep -oE '[0-9a-f]{40}')
    DATA=$(printf '{"message":"Nouvelle adresse HoloClub","content":"%s"%s}' "$CONTENT" "${SHA:+,\"sha\":\"$SHA\"}")
    if curl -fsS -o /dev/null -X PUT -H "Authorization: Bearer $TOKEN" -H 'Accept: application/vnd.github+json' \
        --data "$DATA" "$API"; then
      echo "Adresse fixe mise à jour : https://$(echo "$REPO" | cut -d/ -f1).github.io/$(echo "$REPO" | cut -d/ -f2)/ → $URL"
      exit 0
    fi
    sleep $((i * 3))
  done
  echo "Impossible de mettre à jour l'adresse fixe (GITHUB_TOKEN valide ? droit Contents sur $REPO ?)."
  exit 1
fi

GH=${GH:-$HOME/.local/bin/gh}
command -v "$GH" >/dev/null 2>&1 || GH=gh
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
