"""Start an isolated e2e-test3 server without storing runtime data in this folder."""

from __future__ import annotations

import os
import logging
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
PACKAGE_ROOT = SCRIPT_DIR.parent
REPO_ROOT = Path(os.environ.get("E2E_REPO_ROOT", SCRIPT_DIR.parents[1])).resolve()
BACKEND = REPO_ROOT / "backend"
RUNTIME = Path(os.environ.get("E2E_RUNTIME_DIR", PACKAGE_ROOT / ".runtime")).resolve()
PORT = int(os.environ.get("E2E_PORT", "8765"))
RUNTIME.mkdir(parents=True, exist_ok=True)

os.environ["DATABASE_URL"] = "sqlite:///" + (RUNTIME / "review.db").as_posix()
os.environ["LOCAL_SECRETS_FILE"] = str(RUNTIME / "local-secrets.json")
os.environ["UPLOAD_DIR"] = str(RUNTIME / "uploads")
if os.environ.get("E2E_NO_PROXY"):
    os.environ["NO_PROXY"] = os.environ["E2E_NO_PROXY"]

sys.path.insert(0, str(BACKEND))

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)

from sqlmodel import SQLModel  # noqa: E402
from fastapi.responses import FileResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
import uvicorn  # noqa: E402

import app.models  # noqa: E402, F401
from app.core.db import engine  # noqa: E402
from app.main import app  # noqa: E402

SQLModel.metadata.create_all(engine)


DIST = REPO_ROOT / "frontend" / "dist"
if not DIST.exists():
    raise SystemExit("Frontend build not found. Run the frontend build before starting the server.")
app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="e2e-assets")


@app.get("/{path:path}", include_in_schema=False)
def spa(path: str):
    return FileResponse(DIST / "index.html")


uvicorn.run(app, host="127.0.0.1", port=PORT)
