# Rezekify Deployment Guide (Decoupled Vercel + AWS EC2 1-Door Architecture)

Rezekify uses a **decoupled 1-door production architecture** deployed exclusively through **GitHub Actions CI/CD**:

- **Frontend & Single Entry Gateway (Vercel):** React 18 SPA + Node.js API proxy ([`frontend/api/proxy.ts`](../frontend/api/proxy.ts)) + [`frontend/vercel.json`](../frontend/vercel.json).
- **Backend & Persistence Tier (AWS EC2 / Ubuntu VPS):** [`docker-compose.backend.yml`](../docker-compose.backend.yml) running Caddy Auto-HTTPS ([`docker/caddy/Caddyfile.backend`](../docker/caddy/Caddyfile.backend)), FastAPI (`backend:8000`), and PostgreSQL 16 (`db:5432`).

```text
Browser / Telegram
  │
  ▼ HTTPS (Single Public Entry Door)
[ Vercel ]  React SPA + /api/proxy (rewritten from /api/* and /healthz)
            - Injects X-Gateway-Secret
            - Relays HttpOnly first-party cookies & headers
  │
  ▼ HTTPS (Origin: https://43-218-136-123.sslip.io)
[ EC2 ]     Caddy (:80/:443) -> requires matching X-Gateway-Secret (else 403 Forbidden)
              │
              ▼ internal rezekify_net
            FastAPI (:8000, also enforces X-Gateway-Secret) -> PostgreSQL 16 (:5432)
```

> **Note:** On Vercel Hobby (free tier), proxy request bodies are capped at **4.5 MB** (`413 Payload Too Large`). Frontend client-side WebP compression (`max 1600px`) keeps receipt photos well below this threshold; upgrading to Vercel Pro (`VERCEL_SUPPORT_LARGE_REQUEST_BODY=1` + 4 GB function memory) raises the limit to **20 MiB**.

---

## 1. Prerequisites

### A. AWS EC2 / Ubuntu Server
- Ubuntu 22.04 / 24.04 LTS, 2 GB RAM, recommended 20 GB+ SSD/EBS, swap enabled.
- Docker Engine + Docker Compose v2 (`docker compose version`), `git`, `python3`, `curl`.
- Security Group / Firewall inbound TCP ports: `22` (SSH), `80` (ACME HTTP), `443` (HTTPS). Keep `5432` and `8000` closed to the public internet.

### B. Vercel Project
1. Create or import a Vercel project with **Root Directory set to `frontend`**.
2. Disable automatic Vercel Git deploys if you want **all production releases gated strictly by GitHub Actions CI/CD** (*Project Settings -> Git -> Ignored Build Step* or deploy purely via CLI token from `.github/workflows/deploy-frontend.yml`).
3. Create a **Vercel API Token** (*Account Settings -> Tokens*) and record your **Org ID** and **Project ID** (found in Vercel Dashboard or by running `npx vercel link` inside `frontend/`).

---

## 2. Configure GitHub Repository Secrets

Open **GitHub -> Settings -> Secrets and variables -> Actions -> Repository secrets** and set:

| Secret | Used By | Example / How to Generate |
| :--- | :--- | :--- |
| `VPS_HOST` | `deploy-backend` | EC2 public IP (e.g. `43.218.136.123`) |
| `VPS_USER` | `deploy-backend` | SSH user (`ubuntu` or `deploy`) |
| `VPS_SSH_KEY` | `deploy-backend` | Private SSH key matching `~/.ssh/authorized_keys` on EC2 |
| `VPS_PORT` | `deploy-backend` | Optional SSH port (defaults to `22`) |
| `VPS_APP_DIR` | `deploy-backend` | Target folder on EC2 (e.g. `/home/ubuntu/rezekify`) |
| `APP_DOMAIN` | `deploy-backend` | EC2 HTTPS domain (e.g. `43-218-136-123.sslip.io` or `api.yourdomain.com`) |
| `FRONTEND_ORIGIN` | `deploy-backend` | Exact Vercel URL without trailing slash (e.g. `https://rezekify.vercel.app`) |
| `GATEWAY_SECRET` | **Both BE & FE** | Shared random secret: `openssl rand -hex 32` |
| `BACKEND_ORIGIN` | `deploy-frontend` | Exact EC2 HTTPS origin without trailing slash (e.g. `https://43-218-136-123.sslip.io`) |
| `VERCEL_TOKEN` | `deploy-frontend` | Vercel personal/team API token |
| `VERCEL_ORG_ID` | `deploy-frontend` | Vercel Team / Personal Org ID (`team_...` or `user_...`) |
| `VERCEL_PROJECT_ID` | `deploy-frontend` | Vercel Project ID (`prj_...`) |

---

## 3. Automated CI/CD Pipelines

1. **[`CI Pipeline`](../.github/workflows/ci.yml)** runs on every push and PR to `main`:
   - `backend-ci`: `uv sync --locked --extra dev --python 3.12`, `ruff check .`, `mypy rezekify`, `python -m rezekify.db.init_db`, `pytest -v`.
   - `frontend-ci`: `npm ci --legacy-peer-deps`, `npx tsc --noEmit`, `npm run test`, `npm run build`.
   - `docker-ci`: `bash -n`, `docker compose config -q` (including `docker-compose.backend.yml`), `caddy validate` for `Caddyfile` and `Caddyfile.backend`, and image builds.
2. **After `CI Pipeline` finishes `success` on `main`**, both CD workflows run automatically (and can also be re-run manually via `workflow_dispatch`):
   - **[`CD Deploy Backend (EC2)`](../.github/workflows/deploy-backend.yml):** Clones/pulls `main` on EC2, auto-provisions/updates `.env` (`0600`), runs pre-deploy `./docker/postgres/backup.sh`, ensures daily `02:00` backup cron, builds & starts `docker-compose.backend.yml`, verifies direct public `/healthz` returns **`403`** and `X-Gateway-Secret` `/healthz` returns **`200`**.
   - **[`CD Deploy Frontend (Vercel)`](../.github/workflows/deploy-frontend.yml):** Syncs `BACKEND_ORIGIN` and `GATEWAY_SECRET` into Vercel Production env vars, builds the SPA + `/api/proxy.ts` proxy with `VITE_API_URL=/api/v1`, deploys to Vercel production, and smoke-tests `${FRONTEND_ORIGIN}/healthz`, `/api/v1/settings`, and `/`.

---

## 4. Telegram Webhook Setup (1-Door Mode)

Point Telegram webhooks through the Vercel gateway (so EC2 stays sealed behind `X-Gateway-Secret`):

```bash
curl -fsS -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  -d "url=${FRONTEND_ORIGIN}/api/v1/gateway/telegram/webhook" \
  -d "secret_token=${TELEGRAM_WEBHOOK_SECRET}"

curl -fsS "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getWebhookInfo"
```

Note: Set optional `GEMINI_API_KEYS`, `GROQ_API_KEYS`, `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_BOT_USERNAME` directly in `.env` on EC2; `CD Deploy Backend (EC2)` preserves existing `.env` keys across redeployments.

---

## 5. PostgreSQL Backup & Restore

- Automated daily backups run via cron at `02:00` (`./docker/postgres/backup.sh` -> compressed `pg_dump -Fc` verified via `pg_restore --list`, 7-day retention).
- Restore from backup:
  ```bash
  set -a; source .env; set +a
  docker compose -f docker-compose.backend.yml exec -T db pg_restore \
    -U "${POSTGRES_USER:-rezekify_admin}" \
    -d "${POSTGRES_DB:-rezekify}" \
    --clean --if-exists < backups/<file>.dump
  ```

---

## 6. Post-Deploy Security Checklist

- [ ] Direct request to EC2 `curl -i https://<APP_DOMAIN>/healthz` (without `X-Gateway-Secret`) returns **`403 Forbidden`**.
- [ ] Gateway request to Vercel `curl -fsS https://<your-app>.vercel.app/healthz` returns **`200`** (`{"status":"healthy","database":"connected","version":"1.0.0"}`).
- [ ] Internal backend `/docs` & `/openapi.json` return `404` (`SHOW_DOCS=false`).
- [ ] `pg_stat_activity` shows `0` `idle in transaction` connections.

---

## Appendix: Optional Single-VPS Monolithic Stack

For local testing or self-hosting both frontend Nginx and backend on one VPS without Vercel, use `docker-compose.yml` + `docker-compose.prod.yml` with `docker/caddy/Caddyfile`.
