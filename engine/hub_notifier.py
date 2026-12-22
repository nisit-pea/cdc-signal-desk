"""Central Reporting Hub Push Client (Rev 3.6 / Schema 1.0).

ใช้ส่ง Real-time Push Alert โหมด Bearer Token เมื่อเกิดสัญญาณ BUY/SELL ใหม่เท่านั้น
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from typing import Any

MAX_PUSH_BYTES = 65_536  # 64 KB
PUSH_TIMEOUT_SECONDS = 35  # >= 30s (ยาวกว่างบเวลา 25s ของ Hub)
MAX_RETRIES = 2


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def _parse_retry_after(headers: Any, fallback: int = 5) -> int:
    raw = headers.get("Retry-After") if headers else None
    try:
        sec = int(str(raw).strip())
        return max(1, min(sec, 15))
    except (TypeError, ValueError):
        return fallback


def send_hub_alert(
    *,
    status: str,
    dedup_key: str,
    summary: str,
    cooldown_minutes: int = 60,
    metrics: list[dict[str, Any]] | None = None,
    items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """ส่ง Push Alert ไปยัง Central Reporting Hub (POST /ingest/alert)."""
    base_url = os.getenv("HUB_BASE_URL", "").strip().rstrip("/")
    app_id = os.getenv("HUB_APP_ID", "cdc-signal-desk").strip() or "cdc-signal-desk"
    app_name = os.getenv("HUB_APP_NAME", "CDC Signal Desk").strip() or "CDC Signal Desk"
    push_token = os.getenv("HUB_PUSH_TOKEN", "").strip()

    if not base_url or not push_token:
        return {"ok": False, "skipped": True, "error": "HUB_BASE_URL or HUB_PUSH_TOKEN not set"}
    if status not in ("warning", "critical"):
        raise ValueError("Alert status must be 'warning' or 'critical'")
    if not dedup_key or len(dedup_key) > 128:
        raise ValueError("dedup_key is required and must be <= 128 chars")
    if not summary or len(summary) > 300:
        raise ValueError("summary is required and must be <= 300 chars")

    url = f"{base_url}/ingest/alert"
    last_result: dict[str, Any] = {"ok": False, "http_status": 0, "body": None}

    for attempt in range(MAX_RETRIES + 1):
        payload: dict[str, Any] = {
            "schema_version": "1.0",
            "mode": "alert",
            "app_id": app_id,
            "app_name": app_name,
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "status": status,
            "dedup_key": dedup_key,
            "cooldown_minutes": cooldown_minutes,
            "notify_channels": ["telegram"],
            "summary": summary,
        }
        if metrics:
            payload["metrics"] = metrics
        if items:
            payload["items"] = items

        raw_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(raw_bytes) > MAX_PUSH_BYTES:
            raise ValueError(f"Push alert payload exceeds {MAX_PUSH_BYTES} bytes")

        req = urllib.request.Request(
            url=url,
            data=raw_bytes,
            method="POST",
            headers={
                "Content-Type": "application/json; charset=utf-8",
                "X-App-Id": app_id,
                "Authorization": f"Bearer {push_token}",
            },
        )

        try:
            with _OPENER.open(req, timeout=PUSH_TIMEOUT_SECONDS) as resp:
                code = resp.getcode()
                text = resp.read().decode("utf-8", errors="replace")
                try:
                    parsed: Any = json.loads(text)
                except json.JSONDecodeError:
                    parsed = text
                return {"ok": 200 <= code < 300, "http_status": code, "body": parsed}

        except urllib.error.HTTPError as err:
            code = err.code
            text = err.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                parsed = text
            last_result = {"ok": False, "http_status": code, "body": parsed}

            # Retry เฉพาะ 502 / 503 (รวม 503 In-flight Guard ที่แนบ Retry-After: 5)
            if code in (502, 503) and attempt < MAX_RETRIES:
                time.sleep(_parse_retry_after(err.headers, fallback=5))
                continue
            return last_result

        except (urllib.error.URLError, TimeoutError) as err:
            last_result = {"ok": False, "http_status": 0, "body": {"error": str(err)}}
            if attempt < MAX_RETRIES:
                time.sleep(2 * (attempt + 1))
                continue
            return last_result

    return last_result
