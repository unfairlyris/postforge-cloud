#!/usr/bin/env python3
"""Run on the OpenShorts host. Only watches the explicitly chosen finished-output directory.
Uses curl for streaming uploads, HTTPS only; keeps local receipt file, never deletes source files.
Requires Python 3.8+ and curl. Stop with Ctrl+C.
"""
import argparse, hashlib, json, os, pathlib, subprocess, tempfile, time, urllib.parse
def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""): h.update(chunk)
    return h.hexdigest()
def main():
    p=argparse.ArgumentParser()
    p.add_argument("folder", type=pathlib.Path)
    p.add_argument("--interval",type=int,default=30)
    p.add_argument("--stable-seconds",type=int,default=120)
    p.add_argument("--worker-id",default="openshorts")
    p.add_argument("--receipts",type=pathlib.Path,default=pathlib.Path(".postforge-receipts.json"))
    args=p.parse_args()
    folder=args.folder.resolve()
    if not folder.is_dir() or args.interval<10 or args.stable_seconds<30: p.error("invalid folder or interval")
    origin=os.environ.get("POSTFORGE_API_URL","").rstrip("/")
    token=os.environ.get("POSTFORGE_WORKER_TOKEN","")
    u=urllib.parse.urlsplit(origin)
    if u.scheme!="https" or not u.hostname or u.username or u.password or u.path or u.query or u.fragment or len(token)<32 or any(c in token for c in "\r\n"): p.error("set valid HTTPS origin and WORKER_TOKEN")
    receipts=args.receipts.resolve()
    try: done=json.loads(receipts.read_text("utf-8"))
    except FileNotFoundError: done={}
    if not isinstance(done,dict): p.error("invalid receipt file")
    seen={}
    def request(path,body=None,file=None,sha=None):
        # Secret passed through curl stdin configuration, not command-line arguments.
        auth='header = "Authorization: Bearer '+token.replace('\\','\\\\').replace('"','\\"')+'"\n'
        cmd=["curl","--config","-","--silent","--show-error","--fail-with-body","--max-time","300" if file else "20",origin+path]
        if file:
            name="".join(c if c.isascii() and (c.isalnum() or c in "._-") else "_" for c in file.name)
            cmd+=["-H","Content-Type: application/octet-stream","-H","X-Filename: "+name,"-H","X-Upload-Id: "+sha,"--data-binary","@"+str(file)]
        else: cmd+=["-H","Content-Type: application/json","--data-binary",json.dumps(body)]
        r=subprocess.run(cmd,input=auth,text=True,capture_output=True)
        if r.returncode: raise RuntimeError("transfer rejected or network error")
        return json.loads(r.stdout)
    def heartbeat(status,job=""):
        try: request("/api/v1/worker/heartbeat",{"id":args.worker_id,"name":"OpenShorts","status":status,"job":job})
        except Exception: print("Heartbeat failed",flush=True)
    while True:
        heartbeat("idle")
        current=set()
        for f in sorted(folder.glob("*.mp4")):
            if not f.is_file() or f.is_symlink(): continue
            current.add(f)
            try:
                st=f.stat();sig=(st.st_size,st.st_mtime_ns)
                previous=seen.get(f)
                if not previous or previous[0]!=sig: seen[f]=(sig,time.monotonic());continue
                if time.monotonic()-previous[1]<args.stable_seconds: continue
                if st.st_size<12 or st.st_size>80000000: continue
                fp=str(f);old=done.get(fp)
                if isinstance(old,dict) and old.get("sig")==list(sig): continue
                sha=digest(f)
                if (f.stat().st_size,f.stat().st_mtime_ns)!=sig: continue
                heartbeat("uploading",f.name)
                result=request("/api/v1/worker/upload",file=f,sha=sha)
                if not result.get("id"): raise RuntimeError("missing receipt")
                done[fp]={"sig":list(sig),"sha":sha,"id":result["id"]}
                receipts.parent.mkdir(parents=True,exist_ok=True)
                with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=receipts.parent,delete=False) as tmp:
                    json.dump(done,tmp);tempname=tmp.name
                os.replace(tempname,receipts)
                print("Transferred:",f.name,flush=True)
            except Exception: print("Transfer failed; retry next scan:",f.name,flush=True)
        seen={f:v for f,v in seen.items() if f in current}
        time.sleep(args.interval)
if __name__=="__main__":
    try: main()
    except KeyboardInterrupt: pass
