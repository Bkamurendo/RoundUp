#!/usr/bin/env bash
# Start local PostgreSQL 16 and Redis natively (cloud sessions / no Docker Hub access).
# Idempotent: safe to run repeatedly. Matches DATABASE_URL / REDIS_URL in .env.example.
set -euo pipefail
service postgresql start >/dev/null
redis-cli ping >/dev/null 2>&1 || redis-server --daemonize yes >/dev/null
for i in $(seq 1 20); do pg_isready -q -h localhost && break; sleep 0.5; done
su postgres -c "psql -tAc \"SELECT 1 FROM pg_roles WHERE rolname='roundup'\" | grep -q 1 || psql -qc \"CREATE ROLE roundup LOGIN CREATEDB CREATEROLE PASSWORD 'roundup'\""
su postgres -c "psql -tAc \"SELECT 1 FROM pg_database WHERE datname='roundup'\" | grep -q 1 || createdb -O roundup roundup"
echo "postgres: $(pg_isready -h localhost)  redis: $(redis-cli ping)"
