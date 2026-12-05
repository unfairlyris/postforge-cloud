"""Dependency-free scoped PostForge client. Never publishes or retries automatically."""
import argparse
import getpass
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

TOKEN = re.compile(r"pf_[A-Za-z0-9_-]{43}\Z")
SAFE_ID = re.compile(r"[A-Za-z0-9_-]{1,80}\Z")
IDEMPOTENCY = re.compile(r"[A-Za-z0-9_-]{8,80}\Z")
MAX_BODY = 262144
MAX_RESPONSE = 524288

class ClientError(Exception):
    pass

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

def base_origin(value):
    p = urllib.parse.urlsplit(value)
    if p.scheme != "https" or not p.hostname or p.username or p.password or p.path not in ("", "/") or p.query or p.fragment:
        raise ClientError("Use an HTTPS workspace origin without path, credentials or query.")
    return f"https://{p.netloc}"

def read_json(stream, limit):
    raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ClientError("JSON exceeds size limit.")
    try:
        return json.loads(raw)
    except (ValueError, UnicodeError) as exc:
        raise ClientError("Invalid JSON.") from exc

class Client:
    def __init__(self, origin, token, opener=None):
        self.origin = base_origin(origin)
        if not isinstance(token, str) or not TOKEN.fullmatch(token):
            raise ClientError("Invalid scoped pf_ token.")
        self.token = token
        self.opener = opener or urllib.request.build_opener(NoRedirect())

    def request(self, operation, *, page=0, post_id=None, payload=None, idempotency_key=None):
        routes = {"status": ("GET", "/api/v1/status"),
                  "media": ("GET", "/api/v1/media"),
                  "posts": ("GET", "/api/v1/posts"),
                  "schedule-context": ("GET", "/api/v1/schedule-requests"),
                  "create-draft": ("POST", "/api/v1/drafts"),
                  "request-schedule": ("POST", "/api/v1/schedule-requests")}
        if operation not in routes:
            raise ClientError("Unsupported operation.")
        method, path = routes[operation]
        if operation in ("media", "posts"):
            if type(page) is not int or not 0 <= page <= 10000:
                raise ClientError("Invalid page.")
            path += "?" + urllib.parse.urlencode({"page": page})
        if operation == "schedule-context":
            if not isinstance(post_id, str) or not SAFE_ID.fullmatch(post_id):
                raise ClientError("Invalid post ID.")
            path += "?" + urllib.parse.urlencode({"postId": post_id})
        headers = {"Authorization": "Bearer " + self.token, "Accept": "application/json"}
        data = None
        if method == "POST":
            if not isinstance(idempotency_key, str) or not IDEMPOTENCY.fullmatch(idempotency_key):
                raise ClientError("An explicit idempotency key of 8–80 safe characters is required.")
            if not isinstance(payload, dict):
                raise ClientError("JSON object required.")
            data = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            if len(data) > MAX_BODY:
                raise ClientError("Payload exceeds size limit.")
            headers.update({"Content-Type": "application/json", "Idempotency-Key": idempotency_key})
        req = urllib.request.Request(self.origin + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=15) as response:
                result = read_json(response, MAX_RESPONSE)
                if not isinstance(result, dict):
                    raise ClientError("Unexpected response shape.")
                return result
        except urllib.error.HTTPError as exc:
            # Do not echo server body or credentials to terminal; safe status and code only.
            try:
                result = read_json(exc, 4096)
                code = result.get("code", "") if isinstance(result, dict) else ""
                code = code if isinstance(code, str) and re.fullmatch(r"[a-z_]{1,40}", code) else ""
            except ClientError:
                code = ""
            finally:
                exc.close()
            raise ClientError(f"HTTP {exc.code}" + (f" ({code})" if code else "")) from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise ClientError("Connection failed or outcome unknown; no automatic retry.") from None

def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--url", default=os.environ.get("POSTFORGE_API_URL"))
    sub = p.add_subparsers(dest="operation", required=True)
    sub.add_parser("status")
    for name in ("media", "posts"):
        sub.add_parser(name).add_argument("--page", type=int, default=0)
    sub.add_parser("schedule-context").add_argument("--post-id", required=True)
    for name in ("create-draft", "request-schedule"):
        q = sub.add_parser(name)
        q.add_argument("--body", required=True, help="JSON file or - for stdin")
        q.add_argument("--idempotency-key", required=True)
    args = p.parse_args(argv)
    try:
        if not args.url:
            raise ClientError("Set POSTFORGE_API_URL or --url.")
        token = os.environ.get("POSTFORGE_API_TOKEN") or getpass.getpass("PostForge scoped token: ")
        client = Client(args.url, token)
        payload = None
        if hasattr(args, "body"):
            if args.body == "-":
                payload = read_json(sys.stdin.buffer, MAX_BODY)
            else:
                with open(args.body, "rb") as stream:
                    payload = read_json(stream, MAX_BODY)
        result = client.request(args.operation, page=getattr(args, "page", 0), post_id=getattr(args, "post_id", None), payload=payload, idempotency_key=getattr(args, "idempotency_key", None))
        print(json.dumps(result, ensure_ascii=True, indent=2))
        return 0
    except (ClientError, ValueError, OSError, EOFError) as exc:
        print(str(exc) if isinstance(exc, ClientError) else "Invalid input or file.", file=sys.stderr)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
