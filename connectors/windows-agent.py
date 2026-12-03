#!/usr/bin/env python3
"""PostForge 06A agent: local discovery, durable inventory and scoped heartbeat.
No file uploads or publication. No source modification. Python 3.8+.
"""
import argparse
import json
import os
import pathlib
import re
import shutil
import sqlite3
import stat
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

VERSION = "0.7.0"
STATES = ("stabilizing", "ready", "blocked_storage", "oversize", "needs_review", "missing", "paused")
LIMIT = 1000


def config(path):
    data = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    origin = data.get("api_origin", "").rstrip("/")
    u = urllib.parse.urlsplit(origin)
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.path or u.query or u.fragment:
        raise ValueError("Set a valid HTTPS Worker origin.")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", data.get("worker_id", "")):
        raise ValueError("Invalid worker_id.")
    folders = data.get("folders")
    if not isinstance(folders, list) or not 1 <= len(folders) <= 10:
        raise ValueError("Configure 1–10 explicitly chosen output folders.")
    roots = []
    for item in folders:
        p = pathlib.Path(item["path"]).expanduser()
        if not p.is_absolute() or unsafe(p) or not p.is_dir():
            raise ValueError("Output folder unavailable or unsafe.")
        # Reject reparse/symlink ancestors, not just the final directory.
        if any(unsafe(parent) for parent in p.parents):
            raise ValueError("Output folder has a linked ancestor.")
        root = p.resolve(strict=True)
        if root == pathlib.Path(root.anchor):
            raise ValueError("Do not watch an entire drive.")
        if any(root == q or q in root.parents or root in q.parents for q, _ in roots):
            raise ValueError("Overlapping output folders.")
        recursive = item.get("recursive", False)
        if not isinstance(recursive, bool):
            raise ValueError("recursive must be boolean.")
        roots.append((root, recursive))
    def bounded(key, default, lo, hi):
        v = data.get(key, default)
        if type(v) is not int or not lo <= v <= hi:
            raise ValueError("Invalid " + key)
        return v
    if data.get("allow_upload", False) is not False:
        raise ValueError("06A cannot upload; keep allow_upload false.")
    return {"origin": origin, "id": data["worker_id"], "roots": roots,
            "scan": bounded("scan_seconds", 30, 10, 3600),
            "stable": bounded("stable_seconds", 120, 30, 3600),
            "heartbeat": bounded("heartbeat_seconds", 30, 15, 60),
            "max": bounded("max_file_bytes", 80000000, 12, 80000000)}


def unsafe(p):
    try:
        s = p.lstat()
        return p.is_symlink() or bool(getattr(s, "st_file_attributes", 0) & 0x400)
    except OSError:
        return True


def candidates(roots):
    """Bounded traversal, no links/reparse points, no hidden/temp files."""
    visited = 0
    for root, recursive in roots:
        stack = [root]
        while stack:
            directory = stack.pop()
            if unsafe(directory) or any(unsafe(parent) for parent in directory.parents):
                continue
            with os.scandir(directory) as items:
                for entry in items:
                    visited += 1
                    if visited > LIMIT:
                        return
                    p = pathlib.Path(entry.path)
                    if entry.name.startswith(".") or unsafe(p):
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        if recursive and entry.name.lower() not in ("temp", "tmp", "cache", "__pycache__"):
                            stack.append(p)
                        continue
                    if not entry.is_file(follow_symlinks=False) or p.suffix.lower() != ".mp4" or p.stem.lower().endswith((".partial", ".tmp", ".part")):
                        continue
                    try:
                        resolved = p.resolve(strict=True)
                        resolved.relative_to(root)
                        if unsafe(p):
                            continue
                        yield resolved
                    except (OSError, ValueError):
                        continue


def connect(path):
    db = sqlite3.connect(str(path), timeout=10)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("""CREATE TABLE IF NOT EXISTS inventory(
        path TEXT PRIMARY KEY,size INTEGER,mtime INTEGER,first_seen REAL,
        state TEXT NOT NULL,metadata TEXT,updated REAL)""")
    db.execute("CREATE TABLE IF NOT EXISTS control(key TEXT PRIMARY KEY,value TEXT)")
    db.commit()
    return db


def probe(path):
    exe = shutil.which("ffprobe")
    if not exe:
        return None
    try:
        r = subprocess.run([exe, "-v", "error", "-select_streams", "v:0",
                            "-show_entries", "stream=width,height,codec_name,r_frame_rate:format=duration",
                            "-of", "json", str(path)], capture_output=True, timeout=20, check=True)
        if len(r.stdout) > 65536:
            return None
        v = json.loads(r.stdout)
        s = v["streams"][0]
        def number(v, maximum):
            try:
                n = float(v)
                return n if 0 < n <= maximum else None
            except (TypeError, ValueError):
                return None
        rate = str(s.get("r_frame_rate", "")).split("/")
        fps = number(float(rate[0])/float(rate[1]), 1000) if len(rate) == 2 and float(rate[1]) else None
        codec = str(s.get("codec_name", ""))
        return {"width": number(s.get("width"), 16384), "height": number(s.get("height"), 16384),
                "duration": number(v.get("format", {}).get("duration"), 86400),
                "fps": fps, "codec": codec if re.fullmatch(r"[A-Za-z0-9_]{1,40}", codec) else None}
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError, TypeError, ZeroDivisionError):
        return None


def paused(db):
    return db.execute("SELECT value FROM control WHERE key='paused'").fetchone() == ("1",)


def scan(db, cfg, storage=False, now=None, probe_fn=probe):
    now = time.time() if now is None else now
    if paused(db):
        return
    budget = 4
    for p in candidates(cfg["roots"]):
        try:
            st = p.stat()
            sig = (st.st_size, st.st_mtime_ns)
            old = db.execute("SELECT size,mtime,first_seen,state,metadata FROM inventory WHERE path=?", (str(p),)).fetchone()
            same = old and old[:2] == sig and old[3] != "missing" and old[2] <= now
            first = old[2] if same else now
            meta = old[4] if same else None
            state = "stabilizing"
            if sig[0] < 12 or sig[0] > cfg["max"]:
                state = "oversize"
            elif now - first >= cfg["stable"]:
                if not meta and budget > 0 and (not same or old[3] != 'needs_review'):
                    budget -= 1
                    result = probe_fn(p)
                    meta = json.dumps(result) if result is not None else None
                    state = 'needs_review' if not meta else state
                elif not meta and (not same or old[3] != 'needs_review'):
                    # Do not claim a probe or ready state; retain the stability observation.
                    db.execute("INSERT INTO inventory VALUES(?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size,mtime=excluded.mtime,first_seen=excluded.first_seen,state=excluded.state,metadata=excluded.metadata,updated=excluded.updated", (str(p), *sig, first, 'stabilizing', None, now))
                    db.commit()
                    continue
                st2 = p.stat()
                if unsafe(p) or (st2.st_size, st2.st_mtime_ns) != sig:
                    first, state, meta = now, "stabilizing", None
                else:
                    state = ("ready" if storage else "blocked_storage") if meta else "needs_review"
            db.execute("""INSERT INTO inventory VALUES(?,?,?,?,?,?,?)
              ON CONFLICT(path) DO UPDATE SET size=excluded.size,mtime=excluded.mtime,
              first_seen=excluded.first_seen,state=excluded.state,metadata=excluded.metadata,
              updated=excluded.updated""", (str(p), *sig, first, state, meta, now))
            db.commit()
        except OSError:
            continue
    # Only mark actually missing files; bounded scans are not exhaustive.
    for (name,) in db.execute("SELECT path FROM inventory WHERE state!='missing'").fetchall():
        path = pathlib.Path(name)
        in_scope = any((root in path.parents if recursive else path.parent == root) for root, recursive in cfg['roots'])
        if not in_scope or any(unsafe(parent) for parent in path.parents) or unsafe(path) or not path.is_file():
            db.execute("UPDATE inventory SET state='missing',updated=? WHERE path=?", (now, name))
    db.commit()


def counts(db):
    values = dict(db.execute("SELECT state,COUNT(*) FROM inventory GROUP BY state"))
    return {s: values.get(s, 0) for s in STATES}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def report(cfg, db, token):
    c = counts(db)
    state = "paused" if paused(db) else "blocked_storage" if c["blocked_storage"] else "degraded" if c["needs_review"] else "ready" if c["ready"] else "scanning"
    body = json.dumps({"id": cfg["id"], "version": VERSION, "state": state,
                       "counts": c, "ffprobe": bool(shutil.which("ffprobe"))}).encode()
    req = urllib.request.Request(cfg["origin"] + "/api/v1/agent/heartbeat", data=body,
                                 headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=15) as response:
        result = json.loads(response.read(16384))
    if result.get("ok") is not True or type(result.get("storageEnabled")) is not bool:
        raise ValueError("Invalid heartbeat receipt.")
    return result


def run(cfg, path, token, once=False):
    stop = threading.Event()
    storage = {"enabled": False, "max": cfg["max"]}
    def heartbeat():
        db = connect(path)
        try:
            while not stop.is_set():
                try:
                    v = report(cfg, db, token)
                    storage["enabled"] = v["storageEnabled"]
                    if type(v.get("maxFileBytes")) is int and 12 <= v["maxFileBytes"] <= 80000000:
                        storage["max"] = min(cfg["max"], v["maxFileBytes"])
                    print("Heartbeat accepted; storage:", storage["enabled"], flush=True)
                except (OSError, ValueError, urllib.error.URLError):
                    storage["enabled"] = False
                    print("Heartbeat failed (network, enrollment or response).", flush=True)
                if once:
                    break
                stop.wait(cfg["heartbeat"])
        finally:
            db.close()
    db = connect(path)
    thread = threading.Thread(target=heartbeat, daemon=True)
    try:
        if once:
            # Read server availability before the scan, then report current inventory.
            heartbeat()
            scan(db, {**cfg, 'max': storage['max']}, storage['enabled'])
            heartbeat()
            return
        thread.start()
        while True:
            scan(db, {**cfg, "max": storage["max"]}, storage["enabled"])
            stop.wait(cfg["scan"])
    finally:
        stop.set()
        if thread.is_alive():
            thread.join(16)
        db.close()


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--config", required=True)
    p.add_argument("--db", default="postforge-agent.sqlite3")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor")
    dry = sub.add_parser("scan")
    dry.add_argument("--dry-run", action="store_true", required=True)
    r = sub.add_parser("run")
    r.add_argument("--once", action="store_true")
    for cmd in ("status", "pause", "resume", "retry", "export-diagnostics"):
        sub.add_parser(cmd)
    args = p.parse_args(argv)
    try:
        cfg = config(args.config)
        if args.command == "doctor":
            print(json.dumps({"version": VERSION, "folders": len(cfg["roots"]), "ffprobe": bool(shutil.which("ffprobe")),
                              "token_configured": bool(re.fullmatch(r"pfa_[A-Za-z0-9_-]{43}", os.environ.get("POSTFORGE_AGENT_TOKEN", ""))),
                              "upload_supported": False}))
            return 0 if shutil.which("ffprobe") else 2
        if args.command == "scan":
            files = list(candidates(cfg["roots"]))
            print(json.dumps({"candidates": len(files), "oversize": sum(f.stat().st_size > cfg["max"] for f in files), "dry_run": True}))
            return 0
        if args.command == "run":
            token = os.environ.get("POSTFORGE_AGENT_TOKEN", "")
            if not re.fullmatch(r"pfa_[A-Za-z0-9_-]{43}", token):
                raise ValueError("Set scoped POSTFORGE_AGENT_TOKEN in process environment.")
            run(cfg, args.db, token, args.once)
            return 0
        db = connect(args.db)
        try:
            if args.command in ("pause", "resume"):
                db.execute("INSERT OR REPLACE INTO control VALUES('paused',?)", ("1" if args.command == "pause" else "0",))
                db.commit()
            if args.command == "retry":
                db.execute("UPDATE inventory SET metadata=NULL,state='stabilizing',first_seen=? WHERE state='needs_review'", (time.time(),))
                db.commit()
            print(json.dumps({"version": VERSION, "paused": paused(db), "counts": counts(db), "upload_supported": False}))
        finally:
            db.close()
        return 0
    except KeyboardInterrupt:
        return 0
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
        print("Agent configuration, filesystem or database error. Check doctor and local permissions.")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
