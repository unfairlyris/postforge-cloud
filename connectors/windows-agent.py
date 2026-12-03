#!/usr/bin/env python3
"""PostForge 06A agent: local discovery, durable inventory and scoped heartbeat.
Opt-in scoped ingest; no publication or source modification. Python 3.8+.
"""
import argparse
import hashlib
import itertools
import random
from email.utils import parsedate_to_datetime
import uuid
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

VERSION = "0.7.8"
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
    if type(data.get("allow_upload", False)) is not bool:
        raise ValueError("allow_upload must be boolean.")
    if type(data.get("allow_sidecars", False)) is not bool:
        raise ValueError("allow_sidecars must be boolean.")
    if type(data.get("recover_expired", False)) is not bool:
        raise ValueError("recover_expired must be boolean.")
    return {"upload": data.get("allow_upload", False), "sidecars": data.get("allow_sidecars", False), "recover_expired": data.get("recover_expired", False), "origin": origin, "id": data["worker_id"], "roots": roots,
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


def walk_entries(roots):
    """Yield one observation per directory entry, including non-media entries."""
    def walk(root, directory, recursive, depth):
        if depth>32 or unsafe(directory) or any(unsafe(parent) for parent in directory.parents):
            return
        try:
            with os.scandir(directory) as items:
                for entry in items:
                    p=pathlib.Path(entry.path)
                    try:
                        if entry.name.startswith(".") or unsafe(p) or any(unsafe(parent) for parent in p.parents):
                            yield None
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            yield None
                            if recursive and entry.name.lower() not in ("temp","tmp","cache","__pycache__"):
                                yield from walk(root,p,recursive,depth+1)
                            continue
                        if not entry.is_file(follow_symlinks=False) or p.suffix.lower()!=".mp4" or p.stem.lower().endswith((".partial",".tmp",".part")):
                            yield None
                            continue
                        resolved=p.resolve(strict=True)
                        resolved.relative_to(root)
                        yield resolved if not unsafe(p) else None
                    except (OSError,ValueError):
                        yield None
        except OSError:
            return
    for root,recursive in roots:
        yield from walk(root,root,recursive,0)


class Discovery:
    """Bounded traversal; persist a local ordinal, never a remote path.
    On restart replay at most one page of entries per scan before new work.
    Directory ordering can change; wrapping revisits every reachable entry.
    """
    def __init__(self,roots,db=None):
        self.roots=roots
        self.db=db
        self.iterator=None
        self.position=0
        self.replay=0
        self.signature=hashlib.sha256(json.dumps([(str(p),r) for p,r in roots],ensure_ascii=False).encode("utf-8")).hexdigest()
        if db is not None:
            row=db.execute("SELECT value FROM control WHERE key='discovery_checkpoint'").fetchone()
            try:
                saved=json.loads(row[0]) if row else {}
                if saved.get("scope")==self.signature and type(saved.get("position")) is int and 0<=saved["position"]<=10000000:
                    self.position=self.replay=saved["position"]
            except (ValueError,TypeError,AttributeError):
                pass

    def page(self,limit=None):
        limit=LIMIT if limit is None else limit
        if self.iterator is None:
            self.iterator=walk_entries(self.roots)
        if self.replay:
            requested=min(limit,self.replay)
            skipped=len(list(itertools.islice(self.iterator,requested)))
            self.replay-=skipped
            if skipped<requested:
                self.close()
                self.position=self.replay=0
            return []
        entries=list(itertools.islice(self.iterator,limit))
        self.position+=len(entries)
        if len(entries)<limit or self.position>=10000000:
            self.close()
            self.position=self.replay=0
        return [p for p in entries if p is not None]

    def checkpoint(self):
        if self.db is not None:
            self.db.execute("INSERT INTO control(key,value) VALUES('discovery_checkpoint',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                            (json.dumps({"scope":self.signature,"position":self.position}),))
            self.db.commit()

    def close(self):
        if self.iterator is not None:
            self.iterator.close()
            self.iterator=None


def candidates(roots):
    discovery=Discovery(roots)
    try:
        yield from discovery.page()
    finally:
        discovery.close()


def connect(path):
    db = sqlite3.connect(str(path), timeout=10)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("""CREATE TABLE IF NOT EXISTS inventory(
        path TEXT PRIMARY KEY,size INTEGER,mtime INTEGER,first_seen REAL,
        state TEXT NOT NULL,metadata TEXT,updated REAL)""")
    db.execute("CREATE TABLE IF NOT EXISTS control(key TEXT PRIMARY KEY,value TEXT)")
    db.execute("""CREATE TABLE IF NOT EXISTS transfers(path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, state TEXT, attempts INTEGER, next_try REAL, lease REAL, owner TEXT, remote_id TEXT, offset INTEGER)""")
    db.execute("""CREATE TABLE IF NOT EXISTS transfer_errors(path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime INTEGER NOT NULL, category TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS late_sidecars(path TEXT PRIMARY KEY,size INTEGER NOT NULL,mtime INTEGER NOT NULL,remote_id TEXT NOT NULL,
        digest TEXT,pending TEXT,first_seen REAL NOT NULL DEFAULT 0,state TEXT NOT NULL,next_try REAL NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,lease REAL NOT NULL DEFAULT 0,owner TEXT)""")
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


def scan(db, cfg, storage=False, now=None, probe_fn=probe, discovery=None):
    now = time.time() if now is None else now
    if paused(db):
        return
    budget = 4
    for p in (discovery.page() if discovery is not None else candidates(cfg["roots"])):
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
    # Bound missing checks as well. Cursor is local and wraps by path.
    row=db.execute("SELECT value FROM control WHERE key='missing_cursor'").fetchone()
    cursor=row[0] if row else ""
    missing_rows=db.execute("SELECT path FROM inventory WHERE state!='missing' AND path>? ORDER BY path LIMIT ?",(cursor,LIMIT)).fetchall()
    for (name,) in missing_rows:
        path = pathlib.Path(name)
        in_scope = any((root in path.parents if recursive else path.parent == root) for root, recursive in cfg['roots'])
        if not in_scope or any(unsafe(parent) for parent in path.parents) or unsafe(path) or not path.is_file():
            db.execute("UPDATE inventory SET state='missing',updated=? WHERE path=?", (now, name))
    db.execute("INSERT INTO control(key,value) VALUES('missing_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (missing_rows[-1][0] if len(missing_rows)==LIMIT else "",))
    db.commit()
    if discovery is not None:
        discovery.checkpoint()


def counts(db):
    values = dict(db.execute("SELECT state,COUNT(*) FROM inventory GROUP BY state"))
    result = {s: values.get(s, 0) for s in STATES}
    result.update(dict(db.execute("SELECT t.state,COUNT(*) FROM transfers t JOIN inventory i ON t.path=i.path AND t.size=i.size AND t.mtime=i.mtime WHERE i.state!='missing' AND t.state IN ('transferred','retrying') GROUP BY t.state")))
    result['transfer_review'] = db.execute("SELECT COUNT(*) FROM transfers t JOIN inventory i ON t.path=i.path AND t.size=i.size AND t.mtime=i.mtime WHERE i.state!='missing' AND t.state='review'").fetchone()[0]
    return result


def transfer_progress(db, now=None):
    now=time.time() if now is None else now
    active,confirmed,total=db.execute("""SELECT COUNT(*),COALESCE(SUM(t.offset),0),COALESCE(SUM(t.size),0)
        FROM transfers t JOIN inventory i ON t.path=i.path AND t.size=i.size AND t.mtime=i.mtime
        WHERE i.state!='missing' AND t.state='uploading' AND t.lease>?""",(now,)).fetchone()
    return {"active":active,"confirmedBytes":confirmed,"totalBytes":total}


def transfer_errors(db):
    return dict(db.execute("""SELECT e.category,COUNT(*) FROM transfer_errors e
        JOIN transfers t ON t.path=e.path AND t.size=e.size AND t.mtime=e.mtime
        JOIN inventory i ON i.path=t.path AND i.size=t.size AND i.mtime=t.mtime
        WHERE t.state IN ('review','retrying') AND i.state!='missing' GROUP BY e.category"""))


def retry_delay(attempts, now, headers=None):
    delay = min(3600, 30 * 2 ** min(attempts, 7) + random.uniform(0, 15))
    if headers:
        value = headers.get("Retry-After", "")
        try:
            wait = int(value) if value.isdecimal() else parsedate_to_datetime(value).timestamp() - now
            delay = max(delay, min(86400, max(0, wait)))
        except (TypeError, ValueError, OverflowError, AttributeError):
            pass
    return delay


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def report(cfg, db, token):
    c = counts(db)
    state = "paused" if paused(db) else "blocked_storage" if c["blocked_storage"] else "degraded" if c["needs_review"] or c["transfer_review"] else "ready" if c["ready"] else "scanning"
    body = json.dumps({"id": cfg["id"], "version": VERSION, "state": state,
                       "counts": c, "progress": transfer_progress(db), "ffprobe": bool(shutil.which("ffprobe"))}).encode()
    req = urllib.request.Request(cfg["origin"] + "/api/v1/agent/heartbeat", data=body,
                                 headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=15) as response:
        result = json.loads(response.read(16384))
    if result.get("ok") is not True or type(result.get("storageEnabled")) is not bool:
        raise ValueError("Invalid heartbeat receipt.")
    return result



PART = 5 * 1024 * 1024

def ingest_request(cfg, token, action, data, **params):
    query = urllib.parse.urlencode({"agent": cfg["id"], **params})
    binary = isinstance(data, bytes)
    req = urllib.request.Request(cfg["origin"] + "/api/v1/agent/ingest/" + action + "?" + query,
        data=data if binary else json.dumps(data).encode(),
        headers={"Authorization": "Bearer " + token,
                 "Content-Type": "application/octet-stream" if binary else "application/json"})
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=40) as response:
        return json.loads(response.read(32768))

def read_sidecar(path):
    # Explicit opt-in, exact sibling basename, no recursive search or arbitrary files.
    siblings = [path.with_suffix(ext) for ext in (".srt", ".vtt")]
    present = [p for p in siblings if p.exists() or p.is_symlink()]
    if not present:
        return None
    if len(present) != 1:
        raise ValueError("ambiguous subtitle")
    p = present[0]
    if unsafe(p) or any(unsafe(parent) for parent in p.parents) or not p.is_file():
        raise ValueError("unsafe subtitle")
    before = p.stat()
    with p.open("rb") as stream:
        raw = stream.read(128001)
    after = p.stat()
    if unsafe(p) or len(raw)>128000 or (before.st_size,before.st_mtime_ns)!=(after.st_size,after.st_mtime_ns) or len(raw)!=before.st_size:
        raise ValueError("subtitle changed or too large")
    content = raw.decode("utf-8-sig").strip()
    fmt = p.suffix[1:].lower()
    if len(content.encode("utf-16-le"))//2>32000 or "-->" not in content or (fmt=="vtt" and not re.match(r"^WEBVTT(?:\s|$)",content)):
        raise ValueError("invalid subtitle")
    name = re.sub(r"[^A-Za-z0-9._-]","_",p.stem)[:140]+"."+fmt
    return {"name":name,"format":fmt,"content":content}


def subtitle_digest(sub):
    return hashlib.sha256(json.dumps(sub,sort_keys=True,ensure_ascii=False).encode("utf-8")).hexdigest() if sub else None


def late_sidecar_review(db):
    return db.execute("""SELECT COUNT(*) FROM late_sidecars s JOIN transfers t ON t.path=s.path AND t.size=s.size AND t.mtime=s.mtime AND t.remote_id=s.remote_id
        JOIN inventory i ON i.path=t.path AND i.size=t.size AND i.mtime=t.mtime WHERE i.state!='missing' AND s.state='review'""").fetchone()[0]


def sync_late_sidecar(db,cfg,token,clock=time.time,send=ingest_request):
    # Separate from media transfer: never calls start/part/complete or changes its receipt.
    if paused(db) or not cfg.get("upload") or not cfg.get("sidecars"):
        return False
    now=clock()
    owner=uuid.uuid4().hex
    db.execute("BEGIN IMMEDIATE")
    try:
        row=db.execute("""SELECT t.path,t.size,t.mtime,t.remote_id,s.digest,s.pending,COALESCE(s.first_seen,0),COALESCE(s.attempts,0)
            FROM transfers t JOIN inventory i ON i.path=t.path AND i.size=t.size AND i.mtime=t.mtime
            LEFT JOIN late_sidecars s ON s.path=t.path AND s.size=t.size AND s.mtime=t.mtime AND s.remote_id=t.remote_id
            WHERE t.state='transferred' AND t.offset=t.size AND t.remote_id IS NOT NULL AND i.state='ready'
            AND (s.path IS NULL OR (s.state!='review' AND s.next_try<=? AND s.lease<=?))
            ORDER BY COALESCE(s.next_try,0),t.path LIMIT 1""",(now,now)).fetchone()
        if not row:
            db.commit()
            return False
        name,size,mtime,remote,old,pending,first,attempts=row
        db.execute("""INSERT INTO late_sidecars(path,size,mtime,remote_id,digest,pending,first_seen,state,next_try,attempts,lease,owner)
            VALUES(?,?,?,?,?,?,?,'checking',0,?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size,mtime=excluded.mtime,remote_id=excluded.remote_id,
            digest=excluded.digest,pending=excluded.pending,first_seen=excluded.first_seen,state='checking',next_try=0,attempts=excluded.attempts,lease=excluded.lease,owner=excluded.owner""",
            (name,size,mtime,remote,old,pending,first,attempts,now+120,owner))
        db.commit()
    except Exception:
        db.rollback()
        raise
    path=pathlib.Path(name)
    def finish(state,digest=old,seen=None,first_seen=0,delay=300,retries=0):
        db.execute("""UPDATE late_sidecars SET state=?,digest=?,pending=?,first_seen=?,next_try=?,attempts=?,lease=0,owner=NULL
            WHERE path=? AND owner=?""",(state,digest,seen,first_seen,clock()+delay,retries,name,owner))
        db.commit()
    def verify():
        if not any((root in path.parents if recursive else path.parent==root) for root,recursive in cfg["roots"]) or unsafe(path) or any(unsafe(p) for p in path.parents):
            raise ValueError("unsafe source")
        st=path.stat()
        if (st.st_size,st.st_mtime_ns)!=(size,mtime) or not re.fullmatch(r"[a-f0-9-]{36}",remote):
            raise ValueError("changed source or invalid receipt")
        if not db.execute("SELECT 1 FROM transfers WHERE path=? AND size=? AND mtime=? AND remote_id=? AND state='transferred' AND offset=size",(name,size,mtime,remote)).fetchone():
            raise ValueError("receipt changed")
    try:
        verify()
        sub=read_sidecar(path)
        digest=subtitle_digest(sub)
        if not digest or digest==old:
            finish("watching")
            return False
        if old:
            finish("review")
            return False
        if pending!=digest or now<first:
            finish("watching",seen=digest,first_seen=now,delay=cfg["stable"])
            return False
        if now-first<cfg["stable"]:
            finish("watching",seen=digest,first_seen=first,delay=cfg["stable"]-(now-first))
            return False
        verify()
        if paused(db):
            finish("watching",seen=digest,first_seen=first,delay=0,retries=attempts)
            return False
        if read_sidecar(path)!=sub:
            finish("watching",delay=cfg["stable"])
            return False
        ack=send(cfg,token,"sidecar",{"id":remote,"metadata":{},"subtitle":sub})
        if ack.get("id")!=remote or ack.get("sidecar") is not True:
            raise ValueError("invalid sidecar receipt")
        finish("watching",digest=digest)
        return True
    except urllib.error.HTTPError as err:
        permanent=err.code in (400,401,403,404,409,413) or attempts>=4
        finish("review" if permanent else "retrying",seen=pending,first_seen=first,delay=retry_delay(attempts,clock(),err.headers),retries=attempts+1)
    except (ValueError,KeyError,TypeError,IndexError):
        finish("review")
    except OSError:
        finish("review" if attempts>=4 else "retrying",seen=pending,first_seen=first,delay=retry_delay(attempts,clock()),retries=attempts+1)
    return False


def transfer_one(db, cfg, token, clock=time.time, send=ingest_request):
    if paused(db) or not cfg.get("upload"):
        return False
    now = clock()
    owner = uuid.uuid4().hex
    # Claim one current stable file; same DB survives restart. Expired lease recoverable.
    db.execute("BEGIN IMMEDIATE")
    try:
        row = db.execute("""SELECT i.path,i.size,i.mtime,CASE WHEN t.size=i.size AND t.mtime=i.mtime THEN COALESCE(t.attempts,0) ELSE 0 END
          FROM inventory i LEFT JOIN transfers t ON t.path=i.path
          WHERE i.state='ready' AND (t.path IS NULL OR (t.lease<=? AND ((t.size!=i.size OR t.mtime!=i.mtime) OR (t.state NOT IN ('transferred','review') AND t.next_try<=?))))
          ORDER BY i.path LIMIT 1""", (now,now)).fetchone()
        if not row:
            db.commit()
            return False
        name,size,mtime,attempts = row
        db.execute("""INSERT INTO transfers VALUES(?,?,?,'uploading',?,0,?,?,NULL,0)
          ON CONFLICT(path) DO UPDATE SET size=excluded.size,mtime=excluded.mtime,state='uploading',attempts=excluded.attempts,next_try=0,lease=excluded.lease,owner=excluded.owner,remote_id=NULL,offset=0""",
          (name,size,mtime,attempts,now+1200,owner))
        db.commit()
    except Exception:
        db.rollback()
        raise
    path=pathlib.Path(name)
    def verify():
        in_scope = any((root in path.parents if recursive else path.parent == root) for root, recursive in cfg["roots"])
        if not in_scope or unsafe(path) or any(unsafe(p) for p in path.parents):
            raise ValueError("unsafe path")
        st=path.stat()
        if (st.st_size,st.st_mtime_ns)!=(size,mtime):
            raise ValueError("changed")
    def checkpoint(remote,offset):
        result=db.execute("UPDATE transfers SET remote_id=?,offset=?,lease=? WHERE path=? AND owner=?",(remote,offset,clock()+1200,name,owner))
        db.commit()
        if result.rowcount!=1:
            raise ValueError("lease lost")
    def finish(state,delay=0,category=None,consume=True):
        result=db.execute("UPDATE transfers SET state=?,attempts=?,next_try=?,lease=0 WHERE path=? AND owner=?",(state,attempts+int(consume),clock()+delay,name,owner))
        if result.rowcount==1:
            if category:
                db.execute("INSERT OR REPLACE INTO transfer_errors VALUES(?,?,?,?)",(name,size,mtime,category))
            else:
                db.execute("DELETE FROM transfer_errors WHERE path=?",(name,))
        db.commit()
    try:
        verify()
        sidecar=None
        if cfg.get("sidecars"):
            raw=db.execute("SELECT metadata FROM inventory WHERE path=? AND size=? AND mtime=?",(name,size,mtime)).fetchone()
            metadata=json.loads(raw[0]) if raw and raw[0] else {}
            sidecar={"metadata":{k:metadata[k] for k in ("width","height","duration","fps","codec") if metadata.get(k) is not None},"subtitle":read_sidecar(path)}
        hashes=[]
        with path.open("rb") as f:
            while True:
                b=f.read(PART)
                if not b: break
                hashes.append(hashlib.sha256(b).hexdigest())
        verify()
        # Server's acknowledged manifest fingerprint identifies the same bytes across restart.
        clean=re.sub(r"[^A-Za-z0-9._-]","_",path.stem)[:190]+".mp4"
        manifest={"name":clean,"size":size,"hashes":hashes}
        if cfg.get("recover_expired"):
            manifest["recoverExpired"]=True
        v=send(cfg,token,"start",manifest)
        remote=v.get("id")
        offset=v.get("offset")
        if not isinstance(remote,str) or not re.fullmatch(r"[a-f0-9-]{36}",remote) or type(offset) is not int or not 0<=offset<=size or (offset!=size and offset%PART):
            raise ValueError("invalid checkpoint")
        checkpoint(remote,offset)
        with path.open("rb") as f:
            while offset<size:
                if paused(db):
                    finish("retrying",0,consume=False)
                    return False
                verify()
                f.seek(offset)
                b=f.read(PART)
                n=offset//PART
                if hashlib.sha256(b).hexdigest()!=hashes[n]:
                    raise ValueError("changed")
                v=send(cfg,token,"part",b,id=remote,part=n+1)
                if v.get("id")!=remote or v.get("offset")!=offset+len(b):
                    raise ValueError("invalid part receipt")
                offset+=len(b)
                checkpoint(remote,offset)
        verify()
        v=send(cfg,token,"complete",{"id":remote})
        if v.get("receipt") is not True or v.get("id")!=remote or v.get("offset")!=size or v.get("state") not in ("review","approved"):
            raise ValueError("receipt not verified")
        if sidecar is not None and (sidecar["metadata"] or sidecar["subtitle"]):
            verify()
            if paused(db):
                finish("retrying",0,consume=False)
                return False
            # Re-read the sibling to reject changes since manifest preparation.
            if read_sidecar(path)!=sidecar["subtitle"]:
                raise ValueError("subtitle changed")
            ack=send(cfg,token,"sidecar",{"id":remote,**sidecar})
            if ack.get("id")!=remote or ack.get("sidecar") is not True:
                raise ValueError("invalid sidecar receipt")
        if sidecar is not None:
            # Seed acknowledged subtitle hash; missing siblings can arrive later.
            db.execute("""INSERT OR REPLACE INTO late_sidecars(path,size,mtime,remote_id,digest,state,next_try)
                VALUES(?,?,?,?,?,'watching',?)""",(name,size,mtime,remote,subtitle_digest(sidecar["subtitle"]),clock()+300))
        finish("transferred")
        return True
    except urllib.error.HTTPError as err:
        category = ("auth" if err.code in (401,403) else "invalid" if err.code in (400,404,413)
                    else "rate_limit" if err.code==429 else "conflict" if err.code==409
                    else "unavailable" if err.code==503 else "network")
        finish("review" if attempts>=4 or category in ("auth","invalid") else "retrying",
               retry_delay(attempts,clock(),err.headers),category)
    except (ValueError, KeyError, TypeError, IndexError):
        # Invalid local file or ambiguous receipt must be inspected rather than blindly retried.
        finish("review",category="integrity_or_receipt")
    except OSError:
        finish("review" if attempts>=4 else "retrying",retry_delay(attempts,clock()),"network_or_io")
    return False


def run(cfg, path, token, once=False):
    stop = threading.Event()
    storage = {"enabled": False, "max": cfg["max"], "ingest": False}
    def heartbeat():
        db = connect(path)
        try:
            while not stop.is_set():
                try:
                    v = report(cfg, db, token)
                    storage["enabled"] = v["storageEnabled"]
                    storage["ingest"] = v.get("ingestEnabled") is True
                    if type(v.get("maxFileBytes")) is int and 12 <= v["maxFileBytes"] <= 80000000:
                        storage["max"] = min(cfg["max"], v["maxFileBytes"])
                    print("Heartbeat accepted; storage:", storage["enabled"], flush=True)
                except (OSError, ValueError, urllib.error.URLError):
                    storage["enabled"] = False
                    storage["ingest"] = False
                    print("Heartbeat failed (network, enrollment or response).", flush=True)
                if once:
                    break
                stop.wait(cfg["heartbeat"])
        finally:
            db.close()
    db = connect(path)
    thread = threading.Thread(target=heartbeat, daemon=True)
    discovery=Discovery(cfg["roots"],None if once else db)
    try:
        if once:
            # Read server availability before the scan, then report current inventory.
            heartbeat()
            scan(db, {**cfg, 'max': storage['max']}, storage['enabled'], discovery=discovery)
            if storage['enabled'] and storage['ingest']:
                transfer_one(db, cfg, token)
                sync_late_sidecar(db, cfg, token)
            heartbeat()
            return
        thread.start()
        while True:
            scan(db, {**cfg, "max": storage["max"]}, storage["enabled"], discovery=discovery)
            if storage["enabled"] and storage["ingest"]:
                transfer_one(db, cfg, token)
                sync_late_sidecar(db, cfg, token)
            stop.wait(cfg["scan"])
    finally:
        stop.set()
        discovery.close()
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
                              "upload_supported": True, "upload_configured": cfg.get("upload", False), "sidecars_configured": cfg.get("sidecars", False), "expired_recovery_configured": cfg.get("recover_expired", False)}))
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
                db.execute("UPDATE transfers SET state='retrying',attempts=0,next_try=0 WHERE state IN ('review','retrying') AND lease<=?", (time.time(),))
                db.execute("DELETE FROM transfer_errors WHERE path IN (SELECT path FROM transfers WHERE state='retrying' AND attempts=0 AND next_try=0)")
                db.execute("UPDATE late_sidecars SET state='watching',attempts=0,next_try=0 WHERE state IN ('review','retrying') AND lease<=?",(time.time(),))
                db.commit()
            print(json.dumps({"version": VERSION, "paused": paused(db), "counts": counts(db),
                              "transfer_errors": transfer_errors(db), "late_sidecar_review": late_sidecar_review(db), "progress": transfer_progress(db), "upload_supported": True,
                              "upload_configured": cfg.get("upload", False), "sidecars_configured": cfg.get("sidecars", False), "expired_recovery_configured": cfg.get("recover_expired", False)}))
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
