#!/usr/bin/env bash
# Run ON the Tencent CVM (ubuntu@111.229.52.39)
set -euo pipefail

APP_ROOT=/opt/saas-platform
SONG_ROOT=/opt/ai-supermarket
API_DIR="$APP_ROOT/platform-api"
SONG_DIR="$SONG_ROOT/song-factory"

echo "==> ensure packages"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  redis-server postgresql postgresql-contrib python3-venv python3-pip curl git >/dev/null

echo "==> redis"
sudo systemctl enable --now redis-server
redis-cli ping

echo "==> postgres role/db"
sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'saas') THEN
    CREATE ROLE saas LOGIN PASSWORD 'saas_sharedao_2026';
  ELSE
    ALTER ROLE saas WITH PASSWORD 'saas_sharedao_2026';
  END IF;
END$$;
SQL
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='saas_platform'" | grep -q 1 \
  || sudo -u postgres createdb -O saas saas_platform

mkdir -p "$APP_ROOT" "$SONG_ROOT"
echo "bootstrap ok"
