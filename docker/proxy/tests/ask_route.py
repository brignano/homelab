"""The /api/ask route in ../Caddyfile (homelab#538): a press can only name an
answer and an item, and Claude sees the message Caddy wrote, nothing else.

    python3 docker/proxy/tests/ask_route.py --caddy /path/to/caddy

Runs the route's own lines in a plain Caddy, against a stand-in for Claude.
No plugins, no key, no network.
"""
import argparse
import http.client
import json
import os
import pathlib
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ap = argparse.ArgumentParser()
ap.add_argument("--caddy", default="caddy")
caddy = ap.parse_args().caddy

seen = []


class Claude(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Transfer-Encoding") == "chunked":
            body = b""
            while size := int(self.rfile.readline(), 16):
                body += self.rfile.read(size)
                self.rfile.readline()
            self.rfile.readline()
        else:
            body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        seen.append((self.path, {k.lower(): v for k, v in self.headers.items()}, body))
        self.send_response(200)
        self.send_header("Set-Cookie", "a=b")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(b'{"claude_code_session_url":"https://claude.ai/code/session_X"}')

    def log_message(self, *a):
        pass


up = ThreadingHTTPServer(("127.0.0.1", 0), Claude)
threading.Thread(target=up.serve_forever, daemon=True).start()
text = (pathlib.Path(__file__).parent.parent / "Caddyfile").read_text()
start = text.index("\thandle /api/ask/ready {")
route = text[start:text.index("\t# Ideas' data call: one fixed file", start)]
assert route.count("https://api.anthropic.com") == 1
route = route.replace("https://api.anthropic.com", f"http://127.0.0.1:{up.server_port}")
with ThreadingHTTPServer(("127.0.0.1", 0), Claude) as free:
    PORT = free.server_port
conf = tempfile.NamedTemporaryFile("w", suffix=".caddyfile", delete=False)
conf.write("{\n\tadmin off\n\tauto_https off\n}\nhttp://:%d {\n%s\n}\n" % (PORT, route))
conf.close()


def call(path, method="POST", body='{"text":"words of my own"}', **headers):
    h = {"Content-Type": "application/json", "Origin": "https://home.test", **{k.replace("_", "-"): v for k, v in headers.items()}}
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=5)
    c.request(method, path, body=body, headers={k: v for k, v in h.items() if v})
    r = c.getresponse()
    r.body = r.read()
    return r


def run(**env):
    p = subprocess.Popen([caddy, "run", "--adapter", "caddyfile", "--config", conf.name], stderr=subprocess.DEVNULL,
                         env={**os.environ, "HOMELAB_DOMAIN": "home.test", "CLAUDE_ANSWERS_TASK": "trig_T", **env})
    for _ in range(100):
        try:
            call("/api/ask/ready", "GET", None)
            return p
        except OSError:
            time.sleep(0.1)
    p.kill()
    raise SystemExit("caddy did not start")


p = run(CLAUDE_ANSWERS_TOKEN="key")
try:
    assert call("/api/ask/ready", "GET", None).status == 204
    r = call("/api/ask/answer-2/brignano.io/538?text=mine&beta=1", Cookie="s=1", X_Api_Key="k", Content_Encoding="gzip")
    assert r.status == 200 and b"session_X" in r.body, (r.status, r.body)
    assert not r.getheader("Set-Cookie") and not r.getheader("Access-Control-Allow-Origin")
    (path, head, body), = seen
    assert path == "/v1/claude_code/routines/trig_T/fire", path
    assert json.loads(body) == {"text": "Pressed: answer-2 on brignano/brignano.io#538"}, body
    assert head["authorization"] == "Bearer key" and "cookie" not in head and not {"origin", "x-api-key", "content-encoding"} & set(head), head
    for how in ("start", "later", "explain"):
        assert call(f"/api/ask/{how}/homelab/1").status == 200
    seen.clear()
    for path in ("merge/homelab/1", "answer-5/homelab/1", "start/homelab/0", "start/homelab/1/x", "start/Homelab/1", "start/life/1", "start/brignanoxio/1",
                 "start/a%20b/1", "start/homelab/1%22%7D", "start/homelab/1%0Amore", "start/../homelab/1", "ready/x", ""):
        r = call("/api/ask/" + path)
        assert r.status == 400, (path, r.status)
    for how in ({"method": "GET", "body": None}, {"Origin": None}, {"Origin": "https://evil.example"}, {"Content_Type": "text/plain"}):
        r = call("/api/ask/start/homelab/1", **how)
        assert r.status == 400, (how, r.status)
    assert not seen, seen
finally:
    p.terminate()
    p.wait()
p = run(CLAUDE_ANSWERS_TOKEN="")
try:
    assert call("/api/ask/ready", "GET", None).status == 404
finally:
    p.terminate()
print("ok")
