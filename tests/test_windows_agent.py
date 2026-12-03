import importlib.util
import json
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("agent", pathlib.Path(__file__).parents[1] / "connectors" / "windows-agent.py")
agent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent)

class AgentTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = pathlib.Path(self.tmp.name).resolve(strict=True)
        self.root = self.base / "finished"
        self.root.mkdir()
        self.file = self.root / "clip.mp4"
        self.file.write_bytes(b"x" * 20)
        self.cfg = {"roots": [(self.root, False)], "stable": 30, "max": 100}
        self.db = agent.connect(self.base / "queue.sqlite")
    def tearDown(self):
        self.db.close()
        self.tmp.cleanup()
    def test_discovery_restart_and_pause(self):
        agent.scan(self.db, self.cfg, now=100)
        self.assertEqual(agent.counts(self.db)["stabilizing"], 1)
        self.db.close()
        self.db = agent.connect(self.base / "queue.sqlite")
        agent.scan(self.db, self.cfg, now=131, probe_fn=lambda p: {"width": 1080})
        self.assertEqual(agent.counts(self.db)["blocked_storage"], 1)
        agent.scan(self.db, self.cfg, storage=True, now=132)
        self.assertEqual(agent.counts(self.db)["ready"], 1)
        self.db.execute("INSERT INTO control VALUES('paused','1')")
        self.db.commit()
        self.file.write_bytes(b"y" * 25)
        agent.scan(self.db, self.cfg, now=133)
        self.assertEqual(agent.counts(self.db)["ready"], 1)
        self.db.execute("DELETE FROM control")
        self.db.commit()
        agent.scan(self.db, self.cfg, now=134)
        self.assertEqual(agent.counts(self.db)["stabilizing"], 1)
        self.assertEqual(self.file.read_bytes(), b"y" * 25)
    def test_changing_file_and_missing_probe(self):
        agent.scan(self.db, self.cfg, now=100)
        def changing(p):
            p.write_bytes(b"z" * 30)
            return {"width": 1080}
        agent.scan(self.db, self.cfg, now=131, probe_fn=changing)
        self.assertEqual(agent.counts(self.db)["stabilizing"], 1)
        agent.scan(self.db, self.cfg, now=132)
        agent.scan(self.db, self.cfg, now=163, probe_fn=lambda p: None)
        self.assertEqual(agent.counts(self.db)["needs_review"], 1)
        self.assertTrue(self.file.exists())
        with patch.object(agent.shutil, "which", return_value=None):
            self.assertIsNone(agent.probe(self.file))
    def test_links_and_recursion(self):
        nested = self.root / "sub"
        nested.mkdir()
        (nested / "nested.mp4").write_bytes(b"x"*20)
        (self.root / "temp.part.mp4").write_bytes(b"x"*20)
        outside = self.base / "outside.mp4"
        outside.write_bytes(b"x"*20)
        try:
            (self.root / "escape.mp4").symlink_to(outside)
        except OSError:
            pass
        self.assertEqual(list(agent.candidates(self.cfg["roots"])), [self.file.resolve()])
        self.assertEqual(set(agent.candidates([(self.root, True)])), {self.file.resolve(), (nested/"nested.mp4").resolve()})
    def test_config_upload_disabled(self):
        p = self.base / "config.json"
        data = {"api_origin":"https://example.test","worker_id":"test","folders":[{"path":str(self.root)}]}
        p.write_text(json.dumps(data))
        self.assertEqual(agent.config(p)["id"], "test")
        self.assertEqual(agent.config(p)["roots"], [(self.root.resolve(strict=True), False)])
        self.assertEqual(list(agent.candidates(agent.config(p)["roots"])), [self.file.resolve(strict=True)])
        p.write_text(json.dumps({**data,"allow_upload":True}))
        self.assertTrue(agent.config(p)["upload"])
        p.write_text(json.dumps({**data,"allow_upload":"true"}))
        with self.assertRaises(ValueError):
            agent.config(p)
    def test_ingest_retry_and_receipt(self):
        import hashlib
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        cfg={**self.cfg,"upload":True}
        rid="12345678-1234-1234-1234-123456789012"
        calls=[]
        def send(cfg,token,action,data,**params):
            calls.append(action)
            if action=="start":
                self.assertEqual(data["hashes"],[hashlib.sha256(self.file.read_bytes()).hexdigest()])
                return {"id":rid,"offset":0}
            if action=="part":
                return {"id":rid,"offset":20}
            return {"id":rid,"offset":20,"state":"review","receipt":True}
        self.assertFalse(agent.transfer_one(self.db,{**cfg,"upload":False},"secret",clock=lambda:200,send=send))
        self.assertTrue(agent.transfer_one(self.db,cfg,"secret",clock=lambda:200,send=send))
        self.assertEqual(calls,["start","part","complete"])
        self.assertEqual(agent.counts(self.db)["transferred"],1)
        self.db.close()
        self.db=agent.connect(self.base/"queue.sqlite")
        self.assertFalse(agent.transfer_one(self.db,cfg,"secret",clock=lambda:201,send=send))
        self.assertEqual(self.file.read_bytes(),b"x"*20)
    def test_expired_recovery_opt_in_manifest(self):
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        rid="12345678-1234-1234-1234-123456789012"
        def send(cfg,token,action,data,**kwargs):
            if action=="start":
                self.assertIs(data.get("recoverExpired"),True)
                return {"id":rid,"offset":0}
            if action=="part":
                return {"id":rid,"offset":20}
            return {"id":rid,"offset":20,"state":"review","receipt":True}
        self.assertTrue(agent.transfer_one(self.db,{**self.cfg,"upload":True,"recover_expired":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(self.file.read_bytes(),b"x"*20)

    def test_retry_after_and_redacted_error(self):
        from urllib.error import HTTPError
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        def send(*args,**kwargs):
            raise HTTPError("https://private.example",429,"secret text",{"Retry-After":"120"},None)
        self.assertFalse(agent.transfer_one(self.db,{**self.cfg,"upload":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(self.db.execute("SELECT state,attempts,next_try FROM transfers").fetchone(),("retrying",1,320))
        self.assertEqual(agent.transfer_errors(self.db),{"rate_limit":1})
        self.db.close()
        self.db=agent.connect(self.base/"queue.sqlite")
        self.assertEqual(agent.transfer_errors(self.db),{"rate_limit":1})
        self.assertTrue(self.file.exists())

    def test_pausing_transfer_does_not_consume_retry(self):
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        def send(cfg,token,action,data,**kwargs):
            self.assertEqual(action,"start")
            self.db.execute("INSERT OR REPLACE INTO control VALUES('paused','1')")
            self.db.commit()
            return {"id":"12345678-1234-1234-1234-123456789012","offset":0}
        self.assertFalse(agent.transfer_one(self.db,{**self.cfg,"upload":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(self.db.execute("SELECT state,attempts FROM transfers").fetchone(),("retrying",0))
        self.assertEqual(agent.transfer_errors(self.db),{})

    def test_outside_current_scope_never_uploaded(self):
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        other=self.base/"other"
        other.mkdir()
        def send(*args,**kwargs):
            self.fail("Outside configured folder must never be sent")
        self.assertFalse(agent.transfer_one(self.db,{**self.cfg,"roots":[(other,False)],"upload":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(agent.transfer_errors(self.db),{"integrity_or_receipt":1})
        self.assertTrue(self.file.exists())

    def test_opt_in_sidecar_receipt_and_restart(self):
        subtitle=self.file.with_suffix(".srt")
        subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nTest",encoding="utf-8")
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080,"codec":"h264"})
        rid="12345678-1234-1234-1234-123456789012"
        calls=[]
        def send(cfg,token,action,data,**params):
            calls.append(action)
            if action=="start": return {"id":rid,"offset":20}
            if action=="complete": return {"id":rid,"offset":20,"state":"review","receipt":True}
            self.assertEqual(data["metadata"],{"width":1080,"codec":"h264"})
            self.assertEqual(data["subtitle"]["name"],"clip.srt")
            self.assertNotIn(str(self.root),json.dumps(data))
            return {"id":rid,"sidecar":True}
        self.assertTrue(agent.transfer_one(self.db,{**self.cfg,"upload":True,"sidecars":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(calls,["start","complete","sidecar"])
        self.assertTrue(subtitle.exists())
        self.assertEqual(agent.counts(self.db)["transferred"],1)
        self.assertFalse(agent.transfer_one(self.db,{**self.cfg,"upload":True,"sidecars":True},"secret",clock=lambda:201,send=send))

    def test_late_subtitle_only_sync_and_stability(self):
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        rid="12345678-1234-1234-1234-123456789012"
        cfg={**self.cfg,"upload":True,"sidecars":True}
        calls=[]
        def send(cfg,token,action,data,**params):
            calls.append(action)
            if action=="start": return {"id":rid,"offset":20}
            if action=="complete": return {"id":rid,"offset":20,"state":"review","receipt":True}
            return {"id":rid,"sidecar":True}
        self.assertTrue(agent.transfer_one(self.db,cfg,"secret",clock=lambda:200,send=send))
        self.assertEqual(calls,["start","complete","sidecar"])
        calls.clear()
        subtitle=self.file.with_suffix(".srt")
        subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nLate",encoding="utf-8")
        self.assertFalse(agent.sync_late_sidecar(self.db,cfg,"secret",clock=lambda:500,send=send))
        self.assertEqual(calls,[])
        self.assertFalse(agent.sync_late_sidecar(self.db,cfg,"secret",clock=lambda:529,send=send))
        self.db.close()
        self.db=agent.connect(self.base/"queue.sqlite")
        self.assertTrue(agent.sync_late_sidecar(self.db,cfg,"secret",clock=lambda:530,send=send))
        self.assertEqual(calls,["sidecar"])
        self.assertEqual(agent.counts(self.db)["transferred"],1)
        self.assertFalse(agent.sync_late_sidecar(self.db,cfg,"secret",clock=lambda:830,send=send))
        self.assertEqual(calls,["sidecar"])
        subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\nChanged",encoding="utf-8")
        self.assertFalse(agent.sync_late_sidecar(self.db,cfg,"secret",clock=lambda:1130,send=send))
        self.assertEqual(agent.late_sidecar_review(self.db),1)
        self.assertEqual(calls,["sidecar"])
        self.assertEqual(self.file.read_bytes(),b"x"*20)

    def test_ambiguous_or_oversize_sidecar(self):
        self.file.with_suffix(".srt").write_text("1 --> 2",encoding="utf-8")
        self.file.with_suffix(".vtt").write_text("WEBVTT\n1 --> 2",encoding="utf-8")
        with self.assertRaises(ValueError):
            agent.read_sidecar(self.file)
        self.file.with_suffix(".vtt").unlink()
        self.file.with_suffix(".srt").write_bytes(b"x"*128001)
        with self.assertRaises(ValueError):
            agent.read_sidecar(self.file)

    def test_discovery_pages_reach_tail_and_wrap(self):
        for i in range(12):
            (self.root/("clip-%02d.mp4"%i)).write_bytes(b"x"*20)
        for i in range(8):
            (self.root/("skip-%02d.txt"%i)).write_text("skip")
        discovery=agent.Discovery(self.cfg["roots"])
        try:
            found=set()
            for i in range(6):
                found.update(discovery.page(limit=4))
            self.assertEqual(found,set(self.root.glob("*.mp4")))
            self.assertTrue(discovery.page(limit=30))
        finally:
            discovery.close()

    def test_persistent_discovery_cursor_bounded_replay(self):
        for i in range(11):
            (self.root/("persist-%02d.mp4"%i)).write_bytes(b"x"*20)
        expected=[p for p in agent.walk_entries(self.cfg["roots"]) if p is not None]
        d=agent.Discovery(self.cfg["roots"],self.db)
        self.assertEqual(d.page(limit=4),expected[:4])
        d.checkpoint()
        self.assertEqual(d.page(limit=4),expected[4:8])
        d.checkpoint()
        d.close()
        self.db.close()
        self.db=agent.connect(self.base/"queue.sqlite")
        resumed=agent.Discovery(self.cfg["roots"],self.db)
        try:
            self.assertEqual(resumed.page(limit=4),[])
            self.assertEqual(resumed.page(limit=4),[])
            self.assertEqual(resumed.page(limit=4),expected[8:12])
            resumed.checkpoint()
            self.assertEqual(resumed.page(limit=4),[])
            resumed.checkpoint()
            self.assertEqual(resumed.page(limit=4),expected[:4])
        finally:
            resumed.close()
        changed=agent.Discovery([(self.root,True)],self.db)
        try:
            self.assertEqual(changed.replay,0)
        finally:
            changed.close()

    def test_bounded_missing_sweep_wraps(self):
        for i in range(7):
            p=self.root/("absent-%02d.mp4"%i)
            self.db.execute("INSERT INTO inventory VALUES(?,?,?,?,?,?,?)",(str(p),20,1,1,"ready","{}",1))
        self.db.commit()
        with patch.object(agent,"LIMIT",3):
            agent.scan(self.db,self.cfg,now=100)
            self.assertEqual(agent.counts(self.db)["missing"],3)
            agent.scan(self.db,self.cfg,now=101)
            self.assertEqual(agent.counts(self.db)["missing"],6)
            agent.scan(self.db,self.cfg,now=102)
            self.assertEqual(agent.counts(self.db)["missing"],7)

    def test_confirmed_byte_progress(self):
        agent.scan(self.db,self.cfg,now=100)
        agent.scan(self.db,self.cfg,storage=True,now=131,probe_fn=lambda p: {"width":1080})
        rid="12345678-1234-1234-1234-123456789012"
        def send(cfg,token,action,data,**params):
            if action=="start":
                self.assertEqual(agent.transfer_progress(self.db,200),{"active":1,"confirmedBytes":0,"totalBytes":20})
                return {"id":rid,"offset":0}
            if action=="part":
                self.assertEqual(agent.transfer_progress(self.db,200)["confirmedBytes"],0)
                return {"id":rid,"offset":20}
            self.assertEqual(agent.transfer_progress(self.db,200),{"active":1,"confirmedBytes":20,"totalBytes":20})
            return {"id":rid,"offset":20,"state":"review","receipt":True}
        self.assertTrue(agent.transfer_one(self.db,{**self.cfg,"upload":True},"secret",clock=lambda:200,send=send))
        self.assertEqual(agent.transfer_progress(self.db,200),{"active":0,"confirmedBytes":0,"totalBytes":0})

    def test_report_contains_only_counts(self):
        class Reply:
            def __enter__(self): return self
            def __exit__(self,*args): pass
            def read(self,n): return b'{"ok":true,"storageEnabled":false}'
        class Opener:
            def open(inner,req,timeout):
                self.assertEqual(req.full_url,"https://example.test/api/v1/agent/heartbeat")
                d=json.loads(req.data)
                self.assertNotIn(str(self.root),req.data.decode())
                self.assertEqual(d["id"],"test")
                return Reply()
        agent.scan(self.db,self.cfg,now=100)
        with patch.object(agent.urllib.request,"build_opener",return_value=Opener()):
            self.assertFalse(agent.report({"origin":"https://example.test","id":"test"},self.db,"private")["storageEnabled"])

if __name__ == "__main__":
    unittest.main()
