"""HMAC-SHA256 authentication for the Muse long-poll bridge listener.

Signing format (exact; the external listener must match this):

    body_hash = sha256(raw_body).hexdigest()          # b"" when no body
    message   = f"{timestamp}.{nonce}.{METHOD}.{path_with_query}.{body_hash}"
    signature = hmac_sha256(secret, message).hexdigest()

- timestamp: Unix seconds, decimal integer (X-Bridge-Timestamp)
- nonce: unique per request, ASCII, <=128 chars (X-Bridge-Nonce)
- METHOD: uppercase HTTP method
- path_with_query: request path plus "?" + raw query string exactly as
  sent when a query is present (e.g. "/api/v1/bridge/next?wait=55"),
  otherwise just the path (e.g. "/api/v1/bridge/jobs/<id>/result")
- signature header: X-Bridge-Signature

Timestamps older/newer than 5 minutes are rejected. Nonces are stored
in the DB (bridge_nonces) with expiry = timestamp + 300s, so replay is
rejected across workers and a future-dated request cannot be replayed
after a receive-time-based expiry. Result bodies over 64 KiB are
rejected (413) before signature verification. When exhibition mode is
off (or the secret is missing/too short) the bridge does not exist: 404.
"""

import hashlib
import hmac
import re
import time
from datetime import datetime, timezone

from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from rezekify.core.config import settings
from rezekify.db.models import BridgeNonce
from rezekify.db.session import get_db

MAX_TIMESTAMP_SKEW_SECONDS = 300
MAX_BRIDGE_BODY_BYTES = 64 * 1024
MIN_BRIDGE_SECRET_LENGTH = 32

_SIGNATURE_RE = re.compile(r"^[0-9a-f]{64}$")
_NONCE_RE = re.compile(r"^[\x21-\x7e]{1,128}$")
_TIMESTAMP_RE = re.compile(r"^-?\d{1,12}$")


def bridge_secret() -> str:
    return (settings.BRIDGE_HMAC_SECRET or "").strip()


def bridge_enabled() -> bool:
    """Exhibition mode on AND a usable secret configured."""
    return bool(
        settings.EXHIBITION_MODE
        and len(bridge_secret()) >= MIN_BRIDGE_SECRET_LENGTH
    )


def sign_bridge_request(
    secret: str,
    method: str,
    path_with_query: str,
    body: bytes,
    timestamp: int,
    nonce: str,
) -> str:
    body_hash = hashlib.sha256(body or b"").hexdigest()
    message = f"{timestamp}.{nonce}.{method.upper()}.{path_with_query}.{body_hash}"
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()


def record_bridge_nonce(db: Session, nonce: str, timestamp: int) -> bool:
    """Insert nonce with expiry timestamp+skew; False on replay.

    Expired nonces are pruned in the same transaction. The unique PK
    makes replay detection hold across workers.
    """
    now_dt = datetime.fromtimestamp(time.time(), tz=timezone.utc)
    expires_at = datetime.fromtimestamp(
        timestamp + MAX_TIMESTAMP_SKEW_SECONDS, tz=timezone.utc
    )
    db.rollback()
    try:
        db.execute(delete(BridgeNonce).where(BridgeNonce.expires_at <= now_dt))
        db.execute(insert(BridgeNonce).values(nonce=nonce, expires_at=expires_at))
        db.commit()
    except IntegrityError:
        db.rollback()
        return False
    return True


async def require_bridge_hmac(
    request: Request, db: Session = Depends(get_db)
) -> None:
    if not bridge_enabled():
        raise HTTPException(status_code=404, detail="Not Found")
    secret = bridge_secret()

    timestamp_raw = request.headers.get("X-Bridge-Timestamp", "")
    nonce = request.headers.get("X-Bridge-Nonce", "")
    signature = request.headers.get("X-Bridge-Signature", "")
    if (
        not _TIMESTAMP_RE.match(timestamp_raw or "")
        or not _NONCE_RE.match(nonce or "")
        or not _SIGNATURE_RE.match(signature or "")
    ):
        raise HTTPException(status_code=401, detail="Bridge authentication failed.")
    timestamp = int(timestamp_raw)
    now = time.time()
    if abs(now - timestamp) > MAX_TIMESTAMP_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="Bridge authentication failed.")

    content_length = request.headers.get("content-length", "")
    if content_length.isdigit() and int(content_length) > MAX_BRIDGE_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Bridge body too large.")
    body = await request.body()
    if len(body) > MAX_BRIDGE_BODY_BYTES:
        raise HTTPException(status_code=413, detail="Bridge body too large.")

    path_with_query = request.url.path
    if request.url.query:
        path_with_query = f"{path_with_query}?{request.url.query}"
    expected = sign_bridge_request(
        secret, request.method, path_with_query, body, timestamp, nonce
    )
    if not hmac.compare_digest(signature, expected):
        raise HTTPException(status_code=401, detail="Bridge authentication failed.")
    if not record_bridge_nonce(db, nonce, timestamp):
        raise HTTPException(status_code=401, detail="Bridge authentication failed.")
