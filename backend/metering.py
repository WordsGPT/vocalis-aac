"""
Gemini API Usage Metering & Cost Tracking for Vocalis AAC.

Tracks API requests, token counts across text and audio modalities,
and calculates estimated financial expenditure based on official Google Cloud Gemini rates.
"""

from __future__ import annotations

import atexit
import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger("vocalis.metering")

# Storage location (accessible in Vercel /tmp or server environment)
METERING_FILE = Path(os.environ.get("VOCALIS_METERING_FILE", "/tmp/vocalis_gemini_metering.json"))

# Minimum seconds between metering file writes. Writes are coalesced and done
# on a background timer so request handlers never block on disk I/O. Serverless
# deployments (VERCEL=1) default to immediate writes because the process may be
# frozen before a deferred write fires.
_default_interval = "0" if os.environ.get("VERCEL") == "1" else "2.0"
try:
    SAVE_INTERVAL_SECONDS = max(0.0, float(os.environ.get("VOCALIS_METERING_SAVE_INTERVAL", _default_interval)))
except ValueError:
    SAVE_INTERVAL_SECONDS = float(_default_interval)

# Google Gemini API pricing (USD per million tokens).
# NOTE: these rates are estimates and NEED VERIFICATION against the current
# official Gemini price list for the exact models in use (prices differ per
# model generation, e.g. flash vs flash-lite, and change over time).
PRICING_RATES: Dict[str, Dict[str, float]] = {
    # Gemini Flash models (2.5, 3.8, 1.5, 2.0)
    "flash": {
        "input_text_per_m": 0.075,       # $0.075 / 1M text tokens
        "input_audio_per_m": 2.00,        # $2.00 / 1M audio tokens
        "output_text_per_m": 0.30,       # $0.30 / 1M output text tokens
    },
    # Gemini Flash TTS models
    "flash_tts": {
        "input_text_per_m": 0.075,       # $0.075 / 1M text tokens
        "output_audio_per_m": 10.00,     # $10.00 / 1M audio output tokens
    },
    # Gemini Pro models (for fallback or heavier tasks)
    "pro": {
        "input_text_per_m": 1.25,        # $1.25 / 1M text tokens
        "input_audio_per_m": 2.00,
        "output_text_per_m": 5.00,
    },
}


class GeminiMetering:
    def __init__(self, persistence_file: Path = METERING_FILE, save_interval: Optional[float] = None):
        self.file_path = persistence_file
        self._lock = threading.Lock()
        self._io_lock = threading.Lock()
        self._save_interval = SAVE_INTERVAL_SECONDS if save_interval is None else max(0.0, float(save_interval))
        self._save_timer: Optional[threading.Timer] = None
        self._dirty = False
        self._data: Dict[str, Any] = {
            "total_spend_usd": 0.0,
            "total_calls": 0,
            "total_tokens": 0,
            "currency": "USD",
            "last_updated": datetime.now(timezone.utc).isoformat(),
            "by_operation": {
                "stt_diarization": {
                    "calls": 0,
                    "input_text_tokens": 0,
                    "input_audio_tokens": 0,
                    "output_text_tokens": 0,
                    "total_tokens": 0,
                    "spend_usd": 0.0,
                },
                "tts": {
                    "calls": 0,
                    "input_text_tokens": 0,
                    "output_audio_tokens": 0,
                    "total_tokens": 0,
                    "spend_usd": 0.0,
                },
                "suggestions": {
                    "calls": 0,
                    "input_text_tokens": 0,
                    "output_text_tokens": 0,
                    "total_tokens": 0,
                    "spend_usd": 0.0,
                },
                "planning": {
                    "calls": 0,
                    "input_text_tokens": 0,
                    "output_text_tokens": 0,
                    "total_tokens": 0,
                    "spend_usd": 0.0,
                },
            },
            "recent_records": [],
        }
        self._load()

    def _load(self) -> None:
        if self.file_path.exists():
            try:
                with open(self.file_path, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                    if isinstance(saved, dict) and "total_spend_usd" in saved:
                        self._data.update(saved)
            except Exception as e:
                logger.warning("Could not read existing metering file: %s", e)

    def _write_snapshot(self, snapshot: str) -> None:
        with self._io_lock:
            try:
                self.file_path.parent.mkdir(parents=True, exist_ok=True)
                temp_path = self.file_path.with_suffix(".tmp")
                with open(temp_path, "w", encoding="utf-8") as f:
                    f.write(snapshot)
                temp_path.replace(self.file_path)
            except Exception as e:
                logger.warning("Could not save metering state: %s", e)

    def _save(self) -> None:
        """Persist state. Must be called with ``self._lock`` held.

        With a positive save interval the write is coalesced and performed by a
        background timer (cheap per call); otherwise it is written immediately.
        """
        self._dirty = True
        if self._save_interval <= 0:
            self._dirty = False
            self._write_snapshot(json.dumps(self._data, ensure_ascii=False))
            return
        if self._save_timer is None:
            timer = threading.Timer(self._save_interval, self.flush)
            timer.daemon = True
            self._save_timer = timer
            timer.start()

    def flush(self) -> None:
        """Write any pending metering state to disk now."""
        with self._lock:
            self._save_timer = None
            if not self._dirty:
                return
            self._dirty = False
            snapshot = json.dumps(self._data, ensure_ascii=False)
        self._write_snapshot(snapshot)

    def calculate_cost(
        self,
        operation: str,
        input_text_tokens: int = 0,
        input_audio_tokens: int = 0,
        output_text_tokens: int = 0,
        output_audio_tokens: int = 0,
        model: str = "gemini-2.5-flash",
    ) -> float:
        """Calculates estimated cost in USD based on model modality token rates."""
        cost = 0.0
        if "tts" in operation.lower() or "tts" in model.lower():
            rates = PRICING_RATES["flash_tts"]
            cost += (input_text_tokens / 1_000_000.0) * rates["input_text_per_m"]
            cost += (output_audio_tokens / 1_000_000.0) * rates["output_audio_per_m"]
        elif "pro" in model.lower():
            rates = PRICING_RATES["pro"]
            cost += (input_text_tokens / 1_000_000.0) * rates["input_text_per_m"]
            cost += (input_audio_tokens / 1_000_000.0) * rates["input_audio_per_m"]
            cost += (output_text_tokens / 1_000_000.0) * rates["output_text_per_m"]
        else:
            rates = PRICING_RATES["flash"]
            cost += (input_text_tokens / 1_000_000.0) * rates["input_text_per_m"]
            cost += (input_audio_tokens / 1_000_000.0) * rates["input_audio_per_m"]
            cost += (output_text_tokens / 1_000_000.0) * rates["output_text_per_m"]
        return cost

    def record_usage(
        self,
        operation: str,
        model: str,
        input_text_tokens: int = 0,
        input_audio_tokens: int = 0,
        output_text_tokens: int = 0,
        output_audio_tokens: int = 0,
        details: Optional[Dict[str, Any]] = None,
        duration_ms: float = 0.0,
    ) -> Dict[str, Any]:
        """Record an API request, its tokens, and compute cost."""
        with self._lock:
            cost = self.calculate_cost(
                operation=operation,
                input_text_tokens=input_text_tokens,
                input_audio_tokens=input_audio_tokens,
                output_text_tokens=output_text_tokens,
                output_audio_tokens=output_audio_tokens,
                model=model,
            )

            total_call_tokens = (
                input_text_tokens + input_audio_tokens + output_text_tokens + output_audio_tokens
            )

            # Update overall aggregates
            self._data["total_spend_usd"] = round(self._data["total_spend_usd"] + cost, 6)
            self._data["total_calls"] += 1
            self._data["total_tokens"] += total_call_tokens
            self._data["last_updated"] = datetime.now(timezone.utc).isoformat()

            # Update by operation
            op_key = operation.lower()
            if op_key not in self._data["by_operation"]:
                self._data["by_operation"][op_key] = {
                    "calls": 0,
                    "input_text_tokens": 0,
                    "input_audio_tokens": 0,
                    "output_text_tokens": 0,
                    "output_audio_tokens": 0,
                    "total_tokens": 0,
                    "spend_usd": 0.0,
                }

            bucket = self._data["by_operation"][op_key]
            bucket["calls"] = bucket.get("calls", 0) + 1
            bucket["input_text_tokens"] = bucket.get("input_text_tokens", 0) + input_text_tokens
            bucket["input_audio_tokens"] = bucket.get("input_audio_tokens", 0) + input_audio_tokens
            bucket["output_text_tokens"] = bucket.get("output_text_tokens", 0) + output_text_tokens
            bucket["output_audio_tokens"] = bucket.get("output_audio_tokens", 0) + output_audio_tokens
            bucket["total_tokens"] = bucket.get("total_tokens", 0) + total_call_tokens
            bucket["spend_usd"] = round(bucket.get("spend_usd", 0.0) + cost, 6)

            # Store recent record (max 100 entries)
            record = {
                "id": f"call-{int(time.time()*1000)}-{os.urandom(2).hex()}",
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "operation": operation,
                "model": model,
                "input_text_tokens": input_text_tokens,
                "input_audio_tokens": input_audio_tokens,
                "output_text_tokens": output_text_tokens,
                "output_audio_tokens": output_audio_tokens,
                "total_tokens": total_call_tokens,
                "cost_usd": round(cost, 6),
                "duration_ms": round(duration_ms, 1),
                "details": details or {},
            }
            recent = self._data.get("recent_records", [])
            recent.insert(0, record)
            self._data["recent_records"] = recent[:100]

            self._save()
            return record

    def get_summary(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "total_spend_usd": self._data["total_spend_usd"],
                "total_calls": self._data["total_calls"],
                "total_tokens": self._data["total_tokens"],
                "currency": self._data.get("currency", "USD"),
                "last_updated": self._data.get("last_updated"),
                "by_operation": self._data["by_operation"],
                "recent_records": self._data.get("recent_records", [])[:15],
            }

    def reset_metrics(self) -> Dict[str, Any]:
        with self._lock:
            self._data = {
                "total_spend_usd": 0.0,
                "total_calls": 0,
                "total_tokens": 0,
                "currency": "USD",
                "last_updated": datetime.now(timezone.utc).isoformat(),
                "by_operation": {
                    "stt_diarization": {
                        "calls": 0,
                        "input_text_tokens": 0,
                        "input_audio_tokens": 0,
                        "output_text_tokens": 0,
                        "total_tokens": 0,
                        "spend_usd": 0.0,
                    },
                    "tts": {
                        "calls": 0,
                        "input_text_tokens": 0,
                        "output_audio_tokens": 0,
                        "total_tokens": 0,
                        "spend_usd": 0.0,
                    },
                    "suggestions": {
                        "calls": 0,
                        "input_text_tokens": 0,
                        "output_text_tokens": 0,
                        "total_tokens": 0,
                        "spend_usd": 0.0,
                    },
                    "planning": {
                        "calls": 0,
                        "input_text_tokens": 0,
                        "output_text_tokens": 0,
                        "total_tokens": 0,
                        "spend_usd": 0.0,
                    },
                },
                "recent_records": [],
            }
            self._save()
            return {"status": "success", "message": "Metering reset successfully."}


# Shared singleton instance
metering = GeminiMetering()
atexit.register(metering.flush)
