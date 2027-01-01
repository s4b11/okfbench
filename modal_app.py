"""Modal deployment wrapper for OKFBench Chat.

Keeps app/, templates/, static/, knowledge/, and Render files unchanged.
See MODAL_DEPLOY.md for Supabase Secret and Cloudflare Worker setup.
"""
from pathlib import Path

import modal

ROOT = Path(__file__).resolve().parent
IGNORE = ["__pycache__", "*.py[cod]"]

image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install_from_requirements(ROOT / "requirements.txt")
    .add_local_dir(ROOT / "app", remote_path="/root/app", copy=True, ignore=IGNORE)
    .add_local_dir(ROOT / "templates", remote_path="/root/templates", copy=True)
    .add_local_dir(ROOT / "static", remote_path="/root/static", copy=True)
    .add_local_dir(ROOT / "knowledge", remote_path="/root/knowledge", copy=True)
)

app = modal.App("okfbench-chat")


@app.function(
    image=image,
    secrets=[modal.Secret.from_name("okfbench-secrets")],
    env={"PYTHONPATH": "/root"},
    min_containers=0,
    max_containers=1,
    scaledown_window=300,
)
@modal.concurrent(max_inputs=20)
@modal.asgi_app(label="okfbench")
def web():
    from app.main import app as fastapi_app

    return fastapi_app
