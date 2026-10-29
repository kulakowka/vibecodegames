#!/usr/bin/env bash
# Выкатить игру на fitstories.app с этого Mac: npm run deploy
# Код уходит rsync'ом (без .env, data и node_modules), образ собирается на сервере.
# .env на сервере кладётся один раз руками: scp .env root@fitstories.app:/srv/vibecodegames/.env
set -euo pipefail
cd "$(dirname "$0")/.."

HOST=${DEPLOY_HOST:-root@fitstories.app}
DIR=/srv/vibecodegames

ssh "$HOST" "mkdir -p $DIR && grep -q '^BOT_TOKEN=.' $DIR/.env" || { echo "на сервере нет $DIR/.env с BOT_TOKEN"; exit 1; }
rsync -az --delete --exclude .git --exclude node_modules --exclude data --exclude .env --exclude assets ./ "$HOST:$DIR/"
ssh "$HOST" "cd $DIR && docker compose -p vibecodegames -f deploy/compose.yml up -d --build --wait --wait-timeout 120 && docker image prune -f >/dev/null && docker compose -p vibecodegames -f deploy/compose.yml ps"
