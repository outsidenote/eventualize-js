#!/usr/bin/env bash
# Runs the pgboss-sample backend (tsx watch) + Vite dev server against the root
# docker-compose Postgres, using a separate "pgboss_sample" database.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

# Workspace packages resolve from dist/, so build them first.
pnpm build

docker compose up -d --wait postgres
exists="$(docker compose exec -T postgres psql -U evdb -d evdb_test -tAc "SELECT 1 FROM pg_database WHERE datname='pgboss_sample'")"
[[ "$exists" == "1" ]] || docker compose exec -T postgres createdb -U evdb pgboss_sample

export POSTGRES_CONNECTION="${POSTGRES_CONNECTION:-postgres://evdb:evdbpassword@localhost:5432/pgboss_sample}"
pnpm --filter @eventualize/postgres-storage-adapter exec prisma migrate deploy
pnpm --parallel --filter pgboss-sample-backend --filter pgboss-sample-frontend run dev
