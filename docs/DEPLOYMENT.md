# Rezekify VPS Deployment Guide

This guide covers deploying Rezekify on a Linux VPS with Docker Compose, automatic HTTPS via Caddy, PostgreSQL backups, and GitHub Actions CI/CD.

---

## 1. Prerequisites

- **OS:** Ubuntu 22.04 / 24.04 LTS or Debian 12 VPS
- **Minimum Spec:** 2 GB RAM, 2 vCPU, 20 GB SSD
- **Software:** Git, `openssl`, Docker Engine, and Docker Compose v2 (`docker compose version`)
- **Firewall (UFW / Cloud Security Group):** Allow inbound TCP ports `22` (SSH), `80` (HTTP ACME challenge & redirect), and `443` (HTTPS). Keep ports `5432` and `8000` closed to the public internet.

```bash
# Example UFW rules on Ubuntu/Debian
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

---

## 2. Production Architecture & Topology

```text
Internet
  │
  ▼ HTTPS (:443) / HTTP (:80)
[ caddy ]         caddy:2.9-alpine (Auto-HTTPS TLS, HSTS, removes Server header)
  │
  ▼ HTTP (:80) over rezekify_net
[ frontend ]      nginx:1.27-alpine (React SPA + /api & /healthz reverse proxy)
  │
  ▼ HTTP (:8000) over rezekify_net
[ backend ]       FastAPI + Uvicorn (UID 10001 non-root, Alembic migrate on boot)
  │
  ▼ TCP (:5432) over rezekify_net
[ db ]            postgres:16-alpine (persistent rezekify_postgres_data volume)
```

In production (`docker-compose.yml` + `docker-compose.prod.yml`), only `caddy` binds host ports `80` and `443`. `frontend`, `backend`, and `db` stay isolated inside `rezekify_net`.

---

## 3. Option A (Recommended): Auto-HTTPS with Caddy

### Step 1: Clone Repository & Initialize `.env`

```bash
git clone https://github.com/grantsam/rezekify.git
cd rezekify
cp .env.docker.example .env
```

### Step 2: Generate Cryptographic Secrets

Generate unique values before starting the stack:

```bash
# Database password, JWT signing key, and Telegram webhook secret
openssl rand -hex 32   # use for POSTGRES_PASSWORD
openssl rand -hex 32   # use for SECRET_KEY
openssl rand -hex 32   # use for TELEGRAM_WEBHOOK_SECRET

# Fernet ENCRYPTION_KEY (required to encrypt BYOK AI API keys at rest)
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
# Or via Docker if Python + cryptography are not installed on the host:
docker run --rm python:3.12-alpine sh -c "pip install -q cryptography && python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'"
```

### Step 3: Choose `APP_DOMAIN` & Configure `.env`

You can use either:
- **Custom domain:** Point an `A` record to your VPS public IP (e.g., `finance.example.com`).
- **Zero-cost instant TLS domain (`sslip.io`):** Replace dots in your VPS IP with dashes + `.sslip.io` (for example, IP `203.0.113.10` becomes `203-0-113-10.sslip.io`). Caddy automatically provisions a Let's Encrypt certificate for either option.

Edit `.env` on the VPS with production values:

```dotenv
ENVIRONMENT=production
SHOW_DOCS=false
APP_DOMAIN=203-0-113-10.sslip.io

POSTGRES_USER=rezekify_admin
POSTGRES_PASSWORD=<generated-hex-32>
POSTGRES_DB=rezekify

SECRET_KEY=<generated-hex-32>
ENCRYPTION_KEY=<generated-fernet-key>
ACCESS_TOKEN_EXPIRE_MINUTES=30
REFRESH_TOKEN_EXPIRE_DAYS=7
COOKIE_SECURE=true

ALLOWED_HOSTS=203-0-113-10.sslip.io,localhost,127.0.0.1
ALLOWED_ORIGINS=https://203-0-113-10.sslip.io
WEB_CONCURRENCY=2

# Optional AI rotary pool & Telegram gateway
GEMINI_API_KEYS=
GROQ_API_KEYS=
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=<generated-hex-32>
TELEGRAM_BOT_USERNAME=
```

Ensure `.env` permissions are restricted to the deploy user:

```bash
chmod 600 .env
```

### Step 4: Build & Launch Production Stack

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

### Step 5: Verify Stack Health

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
curl -fsS "https://${APP_DOMAIN}/healthz"
```

---

## 4. Option B: Staging / IP-Only HTTP Fallback

Use this only for temporary LAN/staging tests without DNS or TLS certificates:

1. In `.env`, set:
   ```dotenv
   ENVIRONMENT=production
   COOKIE_SECURE=false
   ALLOWED_HOSTS=<VPS_IP>,localhost,127.0.0.1
   ALLOWED_ORIGINS=http://<VPS_IP>
   ```
2. Start the base Compose stack without Caddy:
   ```bash
   docker compose up -d --build
   curl -fsS "http://<VPS_IP>/healthz"
   ```

> **Note:** Telegram Bot Webhooks require valid HTTPS (Option A). Do not leave public user traffic on unencrypted HTTP.

---

## 5. Telegram Webhook Setup (Optional, Option A Required)

Once HTTPS is live on `APP_DOMAIN`, register the Telegram webhook with `secret_token`:

```bash
set -a; source .env; set +a
curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=https://${APP_DOMAIN}/api/v1/gateway/telegram/webhook" \
  -d "secret_token=${TELEGRAM_WEBHOOK_SECRET}"

# Verify registration
curl -fsS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo"
```

Confirm `url` matches your HTTPS endpoint and `last_error_message` is absent.

---

## 6. PostgreSQL Backup & Restore

Rezekify includes [`docker/postgres/backup.sh`](../docker/postgres/backup.sh), which creates compressed custom-format dumps (`pg_dump -Fc`), verifies archive integrity with `pg_restore --list`, stores dumps in `./backups/`, and prunes backups older than 7 days.

### Manual Backup

```bash
chmod +x ./docker/postgres/backup.sh
./docker/postgres/backup.sh
```

### Automated Daily Cron Backup (02:00 Server Time)

```bash
crontab -e
```

Add:

```cron
0 2 * * * cd /home/<deploy-user>/rezekify && ./docker/postgres/backup.sh >> /var/log/rezekify-backup.log 2>&1
```

### Restore from Backup

Stop writes or put the backend offline, then restore into the running `db` container:

```bash
set -a; source .env; set +a
docker compose exec -T db pg_restore \
  -U "${POSTGRES_USER:-rezekify_admin}" \
  -d "${POSTGRES_DB:-rezekify}" \
  --clean --if-exists < backups/rezekify_<timestamp>.dump
```

---

## 7. GitHub Actions CI/CD

### CI Pipeline ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml))

Runs automatically on every push and pull request targeting `main`:

1. **`backend-ci`:** `uv sync --locked --extra dev --python 3.12`, `ruff check .`, `mypy rezekify`, `python -m rezekify.db.init_db`, and `pytest -v`.
2. **`frontend-ci`:** `npm ci --legacy-peer-deps`, `npx tsc --noEmit`, `npm run test`, and `npm run build`.
3. **`docker-ci`:** Shell syntax checks (`bash -n`), `docker compose config -q` for base/local/prod overlays, `caddy validate` for `docker/caddy/Caddyfile`, and multi-stage image builds for `Dockerfile.backend` and `frontend/Dockerfile`.

### CD Pipeline ([`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml))

Manual one-click deployment (`workflow_dispatch`) to your VPS over SSH:

1. Runs `./docker/postgres/backup.sh` before deploying (unless `skip_backup=true` is selected).
2. Pulls `origin/main` via fast-forward (`git pull --ff-only origin main`).
3. Rebuilds and restarts `docker-compose.yml` + `docker-compose.prod.yml`.
4. Verifies `/healthz` inside both `backend` and `frontend` containers.

Configure these **GitHub Repository Secrets** (*Settings -> Secrets and variables -> Actions*) before running `CD Deploy to VPS`:

| Secret | Required | Description |
| :--- | :--- | :--- |
| `VPS_HOST` | Yes | VPS public IP or SSH hostname |
| `VPS_USER` | Yes | SSH user with Docker access (e.g., `deploy` or `ubuntu`) |
| `VPS_SSH_KEY` | Yes | Private SSH key matching `~/.ssh/authorized_keys` on the VPS |
| `VPS_PORT` | No | SSH port (defaults to `22`) |
| `VPS_APP_DIR` | No | Absolute path to cloned repo on VPS (defaults to `$HOME/rezekify`) |

---

## 8. Post-Deploy Security & Operations Checklist

- [ ] `docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=50` shows zero fatal startup errors.
- [ ] `curl -s -o /dev/null -w "%{http_code}\n" "https://${APP_DOMAIN}/docs"` returns `404` (`SHOW_DOCS=false`).
- [ ] HTTPS works in browser and cookies have `Secure` and `HttpOnly` flags.
- [ ] Zero hung database transactions (`idle in transaction`):
  ```bash
  docker compose exec -T db psql -U "${POSTGRES_USER}" -d "${POSTGRES_DB}" \
    -c "SELECT pid, state, left(query, 60) FROM pg_stat_activity WHERE state = 'idle in transaction';"
  ```
- [ ] Scheduled `./docker/postgres/backup.sh` cron entry runs and produces verified `.dump` files.
