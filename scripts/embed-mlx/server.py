"""OpenAI-compatible embeddings on this Mac.

Mentor sends document text raw and query text already prefixed
(`Instruct: {task}\\nQuery:{query}`). This server does not add another prefix.
Last-token pooling and L2 normalization come from mlx-embeddings.

    uv run --directory scripts/embed-mlx python server.py

Listens on 127.0.0.1:8081. First start downloads the model.
"""

from __future__ import annotations

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL_ID = os.environ.get("EMBED_MLX_MODEL", "mlx-community/Qwen3-Embedding-0.6B-mxfp8")
HOST = os.environ.get("EMBED_MLX_HOST", "127.0.0.1")
PORT = int(os.environ.get("EMBED_MLX_PORT", "8081"))
EXPECTED_DIM = int(os.environ.get("EMBED_DIM", "1024"))

_model = None
_tokenizer = None
_lock = threading.Lock()


def load_model():
    global _model, _tokenizer
    from mlx_embeddings import load

    print(f"[embed] loading {MODEL_ID}", flush=True)
    _model, _tokenizer = load(MODEL_ID)
    print("[embed] ready", flush=True)


def embed_texts(texts: list[str]) -> list[list[float]]:
    from mlx_embeddings import generate

    if _model is None or _tokenizer is None:
        raise RuntimeError("model is not loaded")
    with _lock:
        # Chunker hard max is 800 tokens. 8192 covers that plus an override
        # without allocating the model's full 32k window for every row.
        output = generate(_model, _tokenizer, texts=texts, max_length=8192)
    vectors = output.text_embeds
    if hasattr(vectors, "tolist"):
        rows = vectors.tolist()
    else:
        rows = [list(row) for row in vectors]
    if len(rows) != len(texts):
        raise RuntimeError(f"model returned {len(rows)} vectors for {len(texts)} inputs")
    for row in rows:
        if len(row) != EXPECTED_DIM:
            raise RuntimeError(f"model returned dim {len(row)}, expected {EXPECTED_DIM}")
    return rows


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        print(f"[embed] {self.address_string()} {fmt % args}", flush=True)

    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/health", "/v1/health"):
            self._send(200, {"status": "ok"})
            return
        if path == "/v1/models":
            self._send(200, {"object": "list", "data": [{"id": MODEL_ID, "object": "model"}]})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path != "/v1/embeddings":
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length", "0"))
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            self._send(400, {"error": "invalid json"})
            return
        raw = payload.get("input", [])
        if isinstance(raw, str):
            texts = [raw]
        elif isinstance(raw, list) and all(isinstance(item, str) for item in raw):
            texts = raw
        else:
            self._send(400, {"error": "input must be a string or an array of strings"})
            return
        if len(texts) == 0:
            self._send(200, {"object": "list", "data": [], "model": MODEL_ID})
            return
        try:
            vectors = embed_texts(texts)
        except Exception as error:
            self._send(500, {"error": str(error)[:300]})
            return
        self._send(
            200,
            {
                "object": "list",
                "model": MODEL_ID,
                "data": [
                    {"object": "embedding", "index": index, "embedding": vector}
                    for index, vector in enumerate(vectors)
                ],
            },
        )


def main() -> None:
    load_model()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"[embed] http://{HOST}:{PORT}/v1/embeddings", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
