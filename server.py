#!/usr/bin/env python3
"""NC Viewer: tiny stdlib-only web server for WebManager app hosting.

Everything runs in the browser; this only serves static/ plus a health check.
(The static/ folder can also be deployed on its own as a WebManager static site.)

Run:  python3 server.py     (http://localhost:8080)

Settings (environment variables, all optional):
  PORT             port to listen on                        (default 8080)
  REQUEST_TIMEOUT  seconds a client may take per request    (default 15)
"""
import base64
import gzip
import hashlib
import json
import mimetypes
import os
import re
import signal
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

BASE = Path(__file__).resolve().parent
STATIC = (BASE / "static").resolve()
DEFAULT_PORT = 8080
DEFAULT_REQUEST_TIMEOUT = 15.0


def read_version():
    """The app version lives only in package.json (release-please bumps it)."""
    try:
        return json.loads((BASE / "package.json").read_text(encoding="utf-8"))["version"]
    except (OSError, ValueError, KeyError):
        return "unknown"


APP_VERSION = read_version()

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/manifest+json", ".webmanifest")

INLINE_SCRIPT = re.compile(r"<script\b(?![^>]*\bsrc\s*=)[^>]*>(.*?)</script>", re.S | re.I)


def inline_script_hashes(folder=STATIC):
    """CSP hashes of every inline <script> (the import map) in the HTML pages.

    Computed from the files at startup, so editing a page never leaves a stale hash.
    """
    hashes = set()
    for page in sorted(folder.glob("*.html")):
        for body in INLINE_SCRIPT.findall(page.read_text(encoding="utf-8")):
            digest = hashlib.sha256(body.encode("utf-8")).digest()
            hashes.add("'sha256-%s'" % base64.b64encode(digest).decode("ascii"))
    return sorted(hashes)


def content_security_policy(hashes):
    script_src = " ".join(["'self'"] + list(hashes))
    return (
        "default-src 'self'; script-src %s; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; "
        "base-uri 'self'; frame-ancestors 'self'" % script_src
    )


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": content_security_policy(inline_script_hashes()),
}
COMPRESSIBLE = {"text/html", "text/css", "text/javascript", "application/json", "application/manifest+json", "image/svg+xml", "text/plain"}


def env_number(name, default, cast, minimum, maximum=float("inf")):
    """Read a numeric setting; exit with a clear message if it is not valid."""
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = cast(raw)
    except ValueError:
        value = None
    if value is None or value != value or not minimum <= value <= maximum:  # value != value: NaN
        sys.exit("NC Viewer: %s must be a number from %s to %s (got %r)" % (name, minimum, maximum, raw))
    return value


def etag_matches(header, etag):
    """True when an If-None-Match header (a list, maybe weak tags or *) names this ETag."""
    if not header:
        return False
    if header.strip() == "*":
        return True
    tags = [t.strip() for t in header.split(",")]
    return any(t[2:] == etag if t.startswith("W/") else t == etag for t in tags)


class Handler(BaseHTTPRequestHandler):
    server_version = "NCViewer"
    sys_version = ""
    timeout = DEFAULT_REQUEST_TIMEOUT  # per socket operation; drops stalled / slow clients

    def log_message(self, fmt, *args):  # quieter, one line per request
        print("%s %s" % (self.address_string(), fmt % args), flush=True)

    def send_headers(self, code, extra):
        self.send_response(code)
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, v)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()

    def send_body(self, code, body, ctype, extra=None):
        headers = {"Content-Type": ctype}
        gz = len(body) > 1024 and ctype.split(";")[0] in COMPRESSIBLE and "gzip" in self.headers.get("Accept-Encoding", "")
        if gz:
            body = gzip.compress(body, 6)
            headers["Content-Encoding"] = "gzip"
            headers["Vary"] = "Accept-Encoding"
        headers["Content-Length"] = str(len(body))
        headers.update(extra or {})
        try:
            self.send_headers(code, headers)
            if self.command != "HEAD":
                self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True  # the browser went away mid-download; nothing to do

    def not_found(self):
        return self.send_body(404, b"Not found", "text/plain; charset=utf-8")

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/api/health":
            body = json.dumps({"ok": True, "version": APP_VERSION}).encode()
            return self.send_body(200, body, "application/json", {"Cache-Control": "no-store"})
        if "\x00" in path:
            return self.not_found()  # no file name can contain a NUL byte
        if path.endswith("/"):
            path += "index.html"
        try:
            target = (STATIC / path.lstrip("/")).resolve()
            if STATIC not in target.parents or not target.is_file():
                return self.not_found()
            st = target.stat()
        except (OSError, ValueError):
            return self.not_found()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("image/svg+xml", "application/manifest+json"):
            ctype += "; charset=utf-8"
        # App files are revalidated on every load (cheap 304s) so a new deploy never
        # mixes old and new modules; the vendored three.js never changes.
        cache = "public, max-age=604800, immutable" if "/vendor/" in path else "no-cache"
        etag = '"%x-%x"' % (st.st_mtime_ns, st.st_size)
        extra = {"Cache-Control": cache, "ETag": etag}
        if target.name == "sw.js":
            extra["Service-Worker-Allowed"] = "/"
        if etag_matches(self.headers.get("If-None-Match"), etag):
            try:
                self.send_headers(304, extra)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True
            return None
        try:
            data = target.read_bytes()
        except OSError:
            return self.not_found()
        return self.send_body(200, data, ctype, extra)

    def do_POST(self):
        self.send_body(405, b"Method not allowed", "text/plain; charset=utf-8", {"Allow": "GET, HEAD"})

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_POST


def main():
    port = env_number("PORT", DEFAULT_PORT, int, 0, 65535)
    Handler.timeout = env_number("REQUEST_TIMEOUT", DEFAULT_REQUEST_TIMEOUT, float, 1)
    httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    httpd.daemon_threads = True

    def stop(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    print("NC Viewer %s on http://0.0.0.0:%d" % (APP_VERSION, httpd.server_address[1]), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
