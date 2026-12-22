#!/usr/bin/env bash
# Noms propres au contrôle : lancé sur un poste, il ne touche pas au hub du README.
# L'exemple nginx du README, pris tel quel, entre un visiteur d'Internet et un vrai hub (image snapticket-hub:ci).
set -euo pipefail
cd "$(dirname "$0")/../.."

NGINX=nginx:stable-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce
ORIGIN=https://preprod.mon-app.fr
VISITOR=203.0.113.9
conf=$(mktemp -d)
trap 'docker rm -f snapticket-check-hub snapticket-check-nginx >/dev/null 2>&1 || true; docker network rm snapticket-check >/dev/null 2>&1 || true; rm -rf "$conf"' EXIT

# La « configuration actuelle » de l'app : une session, vue par auth_request.
app='listen 80; location = /api/me { if ($http_cookie !~ "session=ok") { return 401; } return 204; }'
awk '/^```nginx$/ {on=1; next} /^```$/ {on=0} on' README.md | awk -v app="$app" '/votre configuration actuelle/ {print app; found=1; next} {print} END {exit !found}' > "$conf/default.conf"
chmod 755 "$conf"; chmod 644 "$conf/default.conf"

docker network create snapticket-check >/dev/null
docker run -d --name snapticket-check-hub --network snapticket-check --network-alias snapticket-hub -p 3001:3000 -e GITLAB_TOKEN=ci \
  -e "SNAPTICKET_CONFIG_JSON={\"provider\":\"gitlab\",\"trustProxy\":true,\"projects\":{\"mon-app\":{\"origins\":[\"$ORIGIN\"],\"target\":{\"projectId\":1}}}}" \
  snapticket-hub:ci >/dev/null
docker run -d --name snapticket-check-nginx --network snapticket-check -p 8080:80 -v "$conf:/etc/nginx/conf.d:ro" "$NGINX" >/dev/null

for _ in $(seq 1 20); do curl -fsS -o /dev/null http://localhost:3001/health 2>/dev/null && curl -s -o /dev/null http://localhost:8080/ && break; sleep 1; done

failed=0
expect() { # libellé, statut attendu, arguments de curl
  local label=$1 want=$2 got; shift 2
  got=$(curl -s -o /dev/null -w '%{http_code}' -H "X-Forwarded-For: $VISITOR" -H "CF-Connecting-IP: $VISITOR" "$@") || true
  if [ "$got" = "$want" ]; then echo "ok    $label"; else echo "ÉCHEC $label : $got au lieu de $want"; failed=1; fi
}
key="X-Snapticket-Key: $(printf 'k%.0s' $(seq 1 43))"
app=http://localhost:8080/snapticket
expect "hub atteint sans passer par l'app : refusé" 403 http://localhost:3001/snapticket.js
expect "sans session : refusé par l'app" 401 "$app/snapticket.js"
expect "script du widget" 200 -H "Cookie: session=ok" "$app/snapticket.js"
expect "« Mes retours », sans en-tête Origin" 200 -H "Cookie: session=ok" -H "$key" "$app/v1/reports?project=mon-app&action=mine"
expect "moteur de dictée, sans en-tête Origin" 200 -H "Cookie: session=ok" "$app/v1/reports?project=mon-app&action=voice"
expect "tickets proches" 200 -H "Cookie: session=ok" -H "$key" -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d "{\"type\":\"bug\",\"page\":{\"url\":\"$ORIGIN/\"}}" "$app/v1/reports?project=mon-app&action=similar"
expect "autre site : refusé par le hub" 403 -H "Cookie: session=ok" -H "Origin: https://ailleurs.example.com" -H "Content-Type: application/json" \
  -d '{}' "$app/v1/reports?project=mon-app&action=similar"
[ "$failed" = 0 ] || { docker logs snapticket-check-hub; docker logs snapticket-check-nginx; exit 1; }
