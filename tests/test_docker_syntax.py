"""Tests for Dockerfile directives, Nginx configuration, and Docker Compose manifest."""

from pathlib import Path
import re


def test_backend_dockerfile_syntax_and_security():
    """Verifies Dockerfile.backend multi-stage and non-root security UID 10001."""
    dockerfile_path = Path("Dockerfile.backend")
    assert dockerfile_path.exists(), "Dockerfile.backend must exist at repo root"
    content = dockerfile_path.read_text(encoding="utf-8")

    # Multi-stage build check
    assert "FROM python:3.12-slim AS builder" in content
    assert "FROM python:3.12-slim AS runner" in content

    # Non-root security user (UID 10001)
    assert re.search(r"useradd.*-u\s+10001", content), "Must create dedicated user with UID 10001"
    assert "USER rezekify" in content, "Must switch to non-root rezekify user"

    # Port exposure and entrypoint
    assert "EXPOSE 8000" in content
    assert 'ENTRYPOINT ["/app/docker-entrypoint.sh"]' in content
    assert "--chown=rezekify:rezekify" in content
    assert "alembic.ini" in content, "Dockerfile.backend must copy alembic.ini for migrations"


def test_root_dockerignore_entries():
    """Verifies root .dockerignore excludes sensitive and temporary files."""
    ignore_path = Path(".dockerignore")
    assert ignore_path.exists(), ".dockerignore must exist at repo root"
    content = ignore_path.read_text(encoding="utf-8")
    lines = [line.strip() for line in content.splitlines() if line.strip() and not line.startswith("#")]

    required_ignores = [".git", "__pycache__/", ".env", "frontend/node_modules/", "frontend/e2e/", "coverage/"]
    for pattern in required_ignores:
        assert any(pattern in line for line in lines), f"Missing required ignore pattern: {pattern}"


def test_frontend_nginx_configuration():
    """Verifies Nginx configuration directives for receipt buffer, proxy, and SPA fallback."""
    nginx_path = Path("frontend/nginx.conf")
    assert nginx_path.exists(), "frontend/nginx.conf must exist"
    content = nginx_path.read_text(encoding="utf-8")

    # Receipt upload payload limit (20 Megabytes)
    assert "client_max_body_size 10M;" in content, "Nginx must allow 10M receipt uploads aligned with backend"

    # Reverse proxy directives
    assert "proxy_pass http://backend:8000/api/;" in content
    assert "proxy_pass http://backend:8000/healthz;" in content

    # SPA client routing fallback
    assert "try_files $uri $uri/ /index.html;" in content

    # Performance & Security
    assert "gzip on;" in content
    assert "listen [::]:80;" in content
    assert "server_tokens off;" in content
    assert "set_real_ip_from 172.16.0.0/12;" in content
    assert "real_ip_header X-Forwarded-For;" in content
    assert 'X-Frame-Options "DENY"' in content
    assert 'X-Content-Type-Options "nosniff"' in content
    assert "include /etc/nginx/snippets/security-headers.conf;" in content
    assert "proxy_set_header X-Forwarded-For $remote_addr;" in content
    assert "expires " not in content

    # Static assets regex block relies solely on explicit Cache-Control header
    static_block = re.search(r"location\s+~\*\s+\\\.\(\?:css\|js\|.*?\)\$\s*\{(.*?)\}", content, re.DOTALL)
    assert static_block, "Static assets regex location block must exist"
    assert 'add_header Cache-Control "public, max-age=31536000, immutable" always;' in static_block.group(1)
    assert "include /etc/nginx/snippets/security-headers.conf;" in static_block.group(1)

    # Unhashed boot script must NOT be cached 1 year immutable
    theme_block = re.search(r"location\s*=\s*/theme-init\.js\s*\{(.*?)\}", content, re.DOTALL)
    assert theme_block, "Exact location = /theme-init.js block must exist"
    assert "security-headers.conf" in theme_block.group(1)
    assert "max-age=300, must-revalidate" in theme_block.group(1)
    assert "immutable" not in theme_block.group(1)
    assert content.index("location = /theme-init.js") < content.index(r"location ~* \.(?:css|js|")

    # Security headers snippet verification (CSP hardened without localhost:8000 or unsafe-inline scripts)
    headers_path = Path("frontend/nginx-security-headers.conf")
    assert headers_path.exists(), "frontend/nginx-security-headers.conf must exist"
    headers_content = headers_path.read_text(encoding="utf-8")
    assert 'X-Frame-Options "DENY" always;' in headers_content
    assert 'X-Content-Type-Options "nosniff" always;' in headers_content
    assert "Content-Security-Policy" in headers_content
    assert "localhost:8000" not in headers_content
    assert re.search(r"script-src\s+'self'\s*;", headers_content)


def test_frontend_dockerfile_and_dockerignore():
    """Verifies frontend multi-stage Dockerfile and .dockerignore exclusions."""
    dockerfile_path = Path("frontend/Dockerfile")
    assert dockerfile_path.exists(), "frontend/Dockerfile must exist"
    content = dockerfile_path.read_text(encoding="utf-8")

    # Multi-stage build
    assert "FROM node:20-alpine AS builder" in content
    assert "FROM nginx:1.27-alpine AS runner" in content

    # Build config & expose
    assert "ENV VITE_API_URL=/api/v1" in content
    assert "EXPOSE 80" in content
    assert "HEALTHCHECK" in content

    # Frontend dockerignore
    ignore_path = Path("frontend/.dockerignore")
    assert ignore_path.exists(), "frontend/.dockerignore must exist"
    ignore_content = ignore_path.read_text(encoding="utf-8")
    assert "node_modules" in ignore_content
    assert "dist" in ignore_content


def test_docker_compose_manifest_schema_and_isolation():
    """Verifies Docker Compose services, network boundaries, and healthcheck dependencies without yaml parser."""
    compose_path = Path("docker-compose.yml")
    assert compose_path.exists(), "docker-compose.yml must exist at repo root"
    content = compose_path.read_text(encoding="utf-8")

    # Services existence
    assert re.search(r"^\s+db:", content, re.MULTILINE), "db service missing in docker-compose.yml"
    assert re.search(r"^\s+backend:", content, re.MULTILINE), "backend service missing in docker-compose.yml"
    assert re.search(r"^\s+frontend:", content, re.MULTILINE), "frontend service missing in docker-compose.yml"

    # ponytail: Slicing blocks with regex removes PyYAML dependency; upgrade if deep schema validation is needed.
    db_block = re.search(r"^\s{2}db:(.*?)(?=^\s{2}[a-z_]+:|^[a-z_]+:|\Z)", content, re.MULTILINE | re.DOTALL)
    assert db_block, "db block not found"
    assert "ports:" not in db_block.group(1), "db port must NOT be exposed to host"

    backend_block = re.search(r"^\s{2}backend:(.*?)(?=^\s{2}[a-z_]+:|^[a-z_]+:|\Z)", content, re.MULTILINE | re.DOTALL)
    assert backend_block, "backend block not found"
    assert "ports:" not in backend_block.group(1), "backend port must NOT be exposed to host"

    frontend_block = re.search(r"^\s{2}frontend:(.*?)(?=^\s{2}[a-z_]+:|^[a-z_]+:|\Z)", content, re.MULTILINE | re.DOTALL)
    assert frontend_block, "frontend block not found"
    assert "ports:" in frontend_block.group(1), "frontend must expose host port"
    assert ":80" in frontend_block.group(1) or '"80"' in frontend_block.group(1) or "80:80" in frontend_block.group(1), "frontend must expose port 80"

    # Expose directives
    assert "5432" in db_block.group(1) and "expose:" in db_block.group(1), "5432 must be in db expose directives"
    assert "8000" in backend_block.group(1) and "expose:" in backend_block.group(1), "8000 must be in backend expose directives"

    # Ordered healthcheck dependencies
    assert "condition: service_healthy" in content, "condition: service_healthy must be present for depends_on"

    # Volume and network topologies
    assert "rezekify_postgres_data" in content, "rezekify_postgres_data volume must exist"
    assert "rezekify_net" in content, "rezekify_net network must exist"


def test_compose_requires_password_and_forwards_allowed_hosts():
    content = Path("docker-compose.yml").read_text(encoding="utf-8")
    assert "${POSTGRES_PASSWORD:?" in content
    assert "ALLOWED_HOSTS:" in content
    assert "ALLOWED_HOSTS: ${ALLOWED_HOSTS" in content
    assert "postgres_secure_production_password" not in content
    db_block = re.search(r"^  db:(.*?)(?=^  [a-z_]+:|^volumes:|\Z)", content, re.MULTILINE | re.DOTALL)
    assert db_block and "ports:" not in db_block.group(1)
    assert re.search(r'POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:\?[^}]+}', db_block.group(1))
    assert "localhost:5432" not in db_block.group(1)
    assert re.search(r"^\s+ALLOWED_HOSTS:.*\$\{ALLOWED_HOSTS", content, re.MULTILINE)
    assert "postgres_secure_production_password" not in content

    backend_block = re.search(r"^  backend:(.*?)(?=^  [a-z_]+:|^volumes:|\Z)", content, re.MULTILINE | re.DOTALL)
    assert backend_block
    for env_key in (
        "COOKIE_SECURE:",
        "ENCRYPTION_KEY:",
        "ALLOWED_ORIGINS:",
        "ACCESS_TOKEN_EXPIRE_MINUTES:",
        "REFRESH_TOKEN_EXPIRE_DAYS:",
        "SHOW_DOCS:",
        "SMTP_HOST:",
        "SMTP_PORT:",
        "SMTP_USER:",
        "SMTP_PASSWORD:",
        "SMTP_TLS:",
    ):
        assert env_key in backend_block.group(1), f"{env_key} must be forwarded in docker-compose.yml backend env"


def test_local_compose_db_binding_is_loopback():
    content = Path("docker-compose.local.yml").read_text(encoding="utf-8")
    assert re.search(r"127\.0\.0\.1:\$\{POSTGRES_PORT:-5432\}:5432", content)


def test_ci_and_docker_install_locked_dependencies():
    workflow = Path(".github/workflows/ci.yml").read_text(encoding="utf-8")
    dockerfile = Path("Dockerfile.backend").read_text(encoding="utf-8")
    assert "uv sync --locked --extra dev --python 3.12" in workflow
    assert "uv.lock" in dockerfile
    assert "--locked" in dockerfile
    assert "pip install -e" not in workflow
    assert "pip install --no-cache-dir --prefix=/install ." not in dockerfile
    for command in ("ruff check .", "mypy rezekify", "python -m rezekify.db.init_db", "pytest -v"):
        assert f"uv run --no-sync {command}" in workflow


def test_package_metadata_excludes_non_application_packages():
    content = Path("pyproject.toml").read_text(encoding="utf-8")
    assert '[tool.setuptools.packages.find]' in content
    assert 'include = ["rezekify*"]' in content


def test_env_docker_example_completeness():
    """Verifies that .env.docker.example contains all required production configuration keys."""
    env_path = Path(".env.docker.example")
    assert env_path.exists(), ".env.docker.example must exist"
    content = env_path.read_text(encoding="utf-8")

    expected_vars = [
        "APP_PORT",
        "APP_DOMAIN",
        "POSTGRES_USER",
        "POSTGRES_PASSWORD",
        "POSTGRES_DB",
        "SECRET_KEY",
        "ACCESS_TOKEN_EXPIRE_MINUTES",
        "COOKIE_SECURE",
        "ALLOWED_HOSTS",
        "ALLOWED_ORIGINS",
        "ENCRYPTION_KEY",
        "SHOW_DOCS",
        "WEB_CONCURRENCY",
        "GEMINI_API_KEYS",
        "GROQ_API_KEYS",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_WEBHOOK_SECRET",
        "SMTP_USER",
    ]
    for var in expected_vars:
        assert f"{var}=" in content, f"Missing required env variable: {var}"


def test_docker_entrypoint_syntax_and_permissions():
    """Verifies backend docker entrypoint syntax, line endings, and concurrency limits."""
    entrypoint_path = Path("docker/backend/docker-entrypoint.sh")
    assert entrypoint_path.exists(), "docker-entrypoint.sh must exist"
    raw_bytes = entrypoint_path.read_bytes()
    assert b"\r\n" not in raw_bytes, "docker-entrypoint.sh must use UNIX LF line endings"

    content = raw_bytes.decode("utf-8")
    assert content.startswith("#!/usr/bin/env bash")
    assert "set -eo pipefail" in content
    assert "--limit-concurrency 30" in content, "Must configure uvicorn limit-concurrency to 30"
    assert "172.16.0.0/12" in content, "Must restrict --forwarded-allow-ips to private CIDRs"
    assert '--forwarded-allow-ips "*"' not in content


def test_postgres_backup_script_syntax_and_lf():
    """Verifies docker/postgres/backup.sh exists, uses LF line endings, and uses pg_dump -Fc."""
    backup_path = Path("docker/postgres/backup.sh")
    assert backup_path.exists(), "docker/postgres/backup.sh must exist"
    raw_bytes = backup_path.read_bytes()
    assert b"\r\n" not in raw_bytes, "backup.sh must use UNIX LF line endings"

    content = raw_bytes.decode("utf-8")
    assert content.startswith("#!/usr/bin/env bash")
    assert "set -euo pipefail" in content
    assert "pg_dump" in content and "-Fc" in content
    assert """sh -c 'pg_dump -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-rezekify}" -Fc'""" in content
    assert "pg_restore --list" in content
    assert "rezekify_admin" in content


def test_production_caddy_overlay_and_caddyfile():
    """Verifies docker-compose.prod.yml and Caddyfile Auto-HTTPS production configuration."""
    prod_path = Path("docker-compose.prod.yml")
    assert prod_path.exists(), "docker-compose.prod.yml must exist"
    prod_content = prod_path.read_text(encoding="utf-8")

    assert re.search(r"^\s+caddy:", prod_content, re.MULTILINE)
    assert '"443:443"' in prod_content
    assert "APP_DOMAIN:?" in prod_content
    assert "ports: !reset []" in prod_content
    assert "COOKIE_SECURE: ${COOKIE_SECURE:-true}" in prod_content
    assert "rezekify_caddy_data" in prod_content
    assert "rezekify_caddy_config" in prod_content

    caddyfile_path = Path("docker/caddy/Caddyfile")
    assert caddyfile_path.exists(), "docker/caddy/Caddyfile must exist"
    raw_bytes = caddyfile_path.read_bytes()
    assert b"\r\n" not in raw_bytes, "docker/caddy/Caddyfile must use UNIX LF line endings"

    caddy_content = raw_bytes.decode("utf-8")
    assert "Strict-Transport-Security" in caddy_content
    assert "-Server" in caddy_content
    assert "reverse_proxy frontend:80" in caddy_content
    assert "header_up X-Forwarded-For {remote_host}" in caddy_content


def test_ci_and_cd_workflows_cover_docker_and_vps_deploy():
    """Verifies CI validates decoupled backend stack and CD workflows cover EC2 + Vercel."""
    ci_content = Path(".github/workflows/ci.yml").read_text(encoding="utf-8")
    assert "docker-ci:" in ci_content
    assert "docker-compose.prod.yml" in ci_content
    assert "docker-compose.backend.yml" in ci_content
    assert "Caddyfile.backend" in ci_content
    assert "caddy validate" in ci_content
    assert "Dockerfile.backend" in ci_content
    assert "frontend/Dockerfile" in ci_content
    assert "bash -n" in ci_content

    backend_compose_path = Path("docker-compose.backend.yml")
    assert backend_compose_path.exists(), "docker-compose.backend.yml must exist"
    backend_compose = backend_compose_path.read_text(encoding="utf-8")
    assert re.search(r"^\s+db:", backend_compose, re.MULTILINE)
    assert re.search(r"^\s+backend:", backend_compose, re.MULTILINE)
    assert re.search(r"^\s+caddy:", backend_compose, re.MULTILINE)
    assert not re.search(r"^\s+frontend:", backend_compose, re.MULTILINE)
    assert "GATEWAY_SECRET:?" in backend_compose

    caddy_backend_path = Path("docker/caddy/Caddyfile.backend")
    assert caddy_backend_path.exists(), "docker/caddy/Caddyfile.backend must exist"
    caddy_backend_bytes = caddy_backend_path.read_bytes()
    assert b"\r\n" not in caddy_backend_bytes, "Caddyfile.backend must use UNIX LF line endings"
    caddy_backend = caddy_backend_bytes.decode("utf-8")
    assert "X-Gateway-Secret" in caddy_backend
    assert 'respond "Forbidden" 403' in caddy_backend

    vercel_json_path = Path("frontend/vercel.json")
    assert vercel_json_path.exists(), "frontend/vercel.json must exist"
    vercel_json = vercel_json_path.read_text(encoding="utf-8")
    assert '"/api/(.*)"' in vercel_json
    assert '"/api/proxy"' in vercel_json
    assert Path("frontend/api/proxy.ts").exists(), "frontend/api/proxy.ts must exist"

    deploy_backend_path = Path(".github/workflows/deploy-backend.yml")
    assert deploy_backend_path.exists(), ".github/workflows/deploy-backend.yml must exist"
    deploy_backend = deploy_backend_path.read_text(encoding="utf-8")
    for token in (
        "workflow_run:",
        "workflow_dispatch:",
        "VPS_HOST",
        "VPS_USER",
        "VPS_SSH_KEY",
        "GATEWAY_SECRET",
        "FRONTEND_ORIGIN",
        "docker-compose.backend.yml",
        "backup.sh",
        "/healthz",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USER",
        "SMTP_PASSWORD",
        "SMTP_FROM_EMAIL",
        "SMTP_FROM_NAME",
        "SMTP_TLS",
        "SMTP_HOST_B64",
        "SMTP_PASSWORD_B64",
        "SMTP_FROM_EMAIL_B64",
        "SMTP_FROM_NAME_B64",
        'managed["SMTP_HOST"]',
        'managed["SMTP_PASSWORD"]',
        'managed["SMTP_FROM_EMAIL"]',
        'managed["SMTP_FROM_NAME"]',
        'managed["SMTP_TLS"]',
    ):
        assert token in deploy_backend, f"Missing {token} in deploy-backend.yml"

    deploy_frontend_path = Path(".github/workflows/deploy-frontend.yml")
    assert deploy_frontend_path.exists(), ".github/workflows/deploy-frontend.yml must exist"
    deploy_frontend = deploy_frontend_path.read_text(encoding="utf-8")
    for token in (
        "workflow_run:",
        "workflow_dispatch:",
        "VERCEL_TOKEN",
        "VERCEL_ORG_ID",
        "VERCEL_PROJECT_ID",
        "BACKEND_ORIGIN",
        "GATEWAY_SECRET",
        "/healthz",
    ):
        assert token in deploy_frontend, f"Missing {token} in deploy-frontend.yml"




