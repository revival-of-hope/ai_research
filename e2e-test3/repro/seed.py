"""Seed an isolated e2e-test3 account and optional model provider."""

from __future__ import annotations

import json
import os
import secrets
import sys
from pathlib import Path

import httpx


SCRIPT_DIR = Path(__file__).resolve().parent
PACKAGE_ROOT = SCRIPT_DIR.parent
RUNTIME = Path(os.environ.get("E2E_RUNTIME_DIR", PACKAGE_ROOT / ".runtime")).resolve()
SESSION = RUNTIME / "session.json"
PORT = int(os.environ.get("E2E_PORT", "8765"))
BASE_URL = os.environ.get("E2E_BASE_URL", f"http://127.0.0.1:{PORT}")
MODEL_BASE_URL = os.environ.get("E2E_MODEL_BASE_URL")
MODEL_NAME = os.environ.get("E2E_MODEL_NAME")
MODEL_API_KEY = os.environ.get("E2E_MODEL_API_KEY")
MODEL_PROVIDER_TYPE = os.environ.get("E2E_PROVIDER_TYPE", "deepseek")
PROVIDER_LABEL = os.environ.get("E2E_PROVIDER_LABEL", "E2E Test Model")


def session_values() -> dict:
    if SESSION.exists():
        return json.loads(SESSION.read_text(encoding="utf-8"))
    values = {
        "email": f"e2e-user-{secrets.token_hex(4)}@example.com",
        "password": secrets.token_urlsafe(18),
    }
    SESSION.write_text(json.dumps(values), encoding="utf-8")
    return values


def main() -> None:
    RUNTIME.mkdir(parents=True, exist_ok=True)
    values = session_values()
    with httpx.Client(base_url=BASE_URL, trust_env=False, timeout=30) as client:
        register = client.post("/api/auth/register", json={
            "email": values["email"], "password": values["password"],
        })
        if register.status_code not in {201, 400, 409}:
            raise RuntimeError(f"注册测试账户失败：{register.status_code} {register.text}")
        login = client.post("/api/auth/login", json={
            "email": values["email"], "password": values["password"],
        })
        if login.status_code != 200:
            raise RuntimeError(f"登录测试账户失败：{login.status_code} {login.text}")
        if not MODEL_API_KEY:
            values.pop("provider_id", None)
            SESSION.write_text(json.dumps(values), encoding="utf-8")
            print("已准备隔离账户；未设置 E2E_MODEL_API_KEY，跳过模型预设。")
            return
        if not MODEL_BASE_URL or not MODEL_NAME:
            raise RuntimeError("设置 E2E_MODEL_API_KEY 时还必须设置 E2E_MODEL_BASE_URL 和 E2E_MODEL_NAME")
        providers = client.get("/api/account/providers").json()
        provider = next((item for item in providers if item["name"] == PROVIDER_LABEL), None)
        if provider is None:
            created = client.post("/api/account/providers", json={
                "name": PROVIDER_LABEL,
                "base_url": MODEL_BASE_URL,
                "model": MODEL_NAME,
                "api_key": MODEL_API_KEY,
                "provider_type": MODEL_PROVIDER_TYPE,
            })
            if created.status_code != 201:
                raise RuntimeError(f"创建测试模型预设失败：{created.status_code} {created.text}")
            provider = created.json()
        values["provider_id"] = provider["id"]
        SESSION.write_text(json.dumps(values), encoding="utf-8")
        print(f"已准备隔离账户和模型预设：provider_id={provider['id']}")


if __name__ == "__main__":
    sys.exit(main())
