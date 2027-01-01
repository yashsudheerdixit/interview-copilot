import hmac
import io
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer

import av
import numpy as np

MODEL_SIZE = os.environ.get("WHISPER_MODEL", "tiny.en")
STT_TOKEN = os.environ.get("STT_TOKEN", "")
ALLOWED_HOSTS = {"127.0.0.1", "localhost"}
model = None


def get_model():
    global model
    if model is None:
        from faster_whisper import WhisperModel
        model = WhisperModel(MODEL_SIZE, device="cpu", compute_type="int8", cpu_threads=4)
    return model


def decode_audio_bytes(audio_bytes):
    """Decode any audio container (webm/opus, wav, ogg) to 16kHz mono float32 numpy array."""
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    frames = []
    with av.open(io.BytesIO(audio_bytes)) as container:
        for frame in container.decode(audio=0):
            for resampled in resampler.resample(frame):
                frames.append(resampled.to_ndarray().flatten())
    if not frames:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(frames).astype(np.float32, copy=False)


MAX_AUDIO_BYTES = 25 * 1024 * 1024  # 25 MB safety cap


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, format, *args):
        pass

    def _check_local_and_auth(self, require_token: bool = False) -> bool:
        raw_host = (self.headers.get("Host") or "").split(":", 1)[0].strip().lower()
        if raw_host and raw_host not in ALLOWED_HOSTS:
            self.send_response(403)
            self.end_headers()
            return False
        if require_token and STT_TOKEN:
            provided = self.headers.get("X-STT-Token", "")
            if not hmac.compare_digest(provided, STT_TOKEN):
                self.send_response(401)
                self.end_headers()
                return False
        return True

    def do_GET(self):
        if not self._check_local_and_auth(require_token=False):
            return
        if self.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"ok": True, "model": MODEL_SIZE}).encode())
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        if not self._check_local_and_auth(require_token=True):
            return
        if self.path != "/transcribe":
            self.send_response(404)
            self.end_headers()
            return

        try:
            length = int(self.headers.get("Content-Length", 0))
        except (TypeError, ValueError):
            self.send_response(400)
            self.end_headers()
            return

        if length <= 0:
            self.send_response(400)
            self.end_headers()
            return
        if length > MAX_AUDIO_BYTES:
            self.send_response(413)
            self.end_headers()
            return

        audio_bytes = self.rfile.read(length)
        if not audio_bytes:
            self.send_response(400)
            self.end_headers()
            return

        try:
            audio_arr = decode_audio_bytes(audio_bytes)
            if audio_arr.size < 1600:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"text": ""}).encode())
                return

            m = get_model()
            segments, _ = m.transcribe(
                audio_arr,
                beam_size=1,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 300},
            )
            text = " ".join(seg.text.strip() for seg in segments).strip()

            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"text": text}).encode())
        except Exception as e:
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(e)}).encode())


if __name__ == "__main__":
    # Pre-warm model so first interview question is instant
    get_model()
    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    print(f"READY {port}", flush=True)
    server.serve_forever()
