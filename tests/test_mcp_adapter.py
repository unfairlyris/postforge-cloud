import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock

SCRIPT=pathlib.Path(__file__).resolve().parents[1]/"connectors"/"postforge-mcp.py"
spec=importlib.util.spec_from_file_location("postforge_mcp",SCRIPT)
mcp=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mcp)

def rpc(method,params=None,id=1):
    return {"jsonrpc":"2.0","id":id,"method":method,"params":params or {}}

class McpAdapterTests(unittest.TestCase):
    def ready(self,adapter):
        result=adapter.handle(rpc("initialize",{"protocolVersion":"2025-11-25"}))
        self.assertEqual(result["result"]["protocolVersion"],"2025-11-25")
        self.assertIsNone(adapter.handle({"jsonrpc":"2.0","method":"notifications/initialized"}))

    def test_read_only_and_scope(self):
        client=Mock()
        client.request.return_value={"storage":False}
        a=mcp.Adapter(client,{"status:read","drafts:write"})
        self.assertIn("error",a.handle(rpc("tools/list")))
        self.ready(a)
        tools=a.handle(rpc("tools/list"))["result"]["tools"]
        self.assertEqual([t["name"] for t in tools],["postforge_status"])
        self.assertTrue(tools[0]["annotations"]["readOnlyHint"])
        self.assertIn("error",a.handle(rpc("tools/call",{"name":"postforge_submit_approved_draft","arguments":{}})))
        client.request.assert_not_called()
        result=a.handle(rpc("tools/call",{"name":"postforge_status","arguments":{}}))["result"]
        self.assertFalse(result["isError"]);client.request.assert_called_once_with("status")

    def test_owner_permit_exact_and_expiry(self):
        with tempfile.TemporaryDirectory() as root:
            client=Mock();client.request.return_value={"accepted":True}
            a=mcp.Adapter(client,{"drafts:write","schedule:request"},root);self.ready(a)
            name="postforge_submit_approved_draft"
            payload={"title":"Approved exact draft","madeForKids":False}
            p=pathlib.Path(root)/"owner_1.json"
            permit={"operation":"create-draft","approved":True,"expiresAt":int(time.time())+120,"idempotencyKey":"stable_001","payload":payload}
            p.write_text(json.dumps(permit),encoding="utf-8")
            result=a.handle(rpc("tools/call",{"name":name,"arguments":{"permitId":"owner_1","payload":{}}}))["result"]
            self.assertTrue(result["isError"]);client.request.assert_not_called()
            result=a.handle(rpc("tools/call",{"name":name,"arguments":{"permitId":"owner_1"}}))["result"]
            self.assertFalse(result["isError"]);client.request.assert_called_once_with("create-draft",payload=payload,idempotency_key="stable_001")
            permit["expiresAt"]=1;p.write_text(json.dumps(permit),encoding="utf-8")
            result=a.handle(rpc("tools/call",{"name":name,"arguments":{"permitId":"owner_1"}}))["result"]
            self.assertTrue(result["isError"]);self.assertEqual(client.request.call_count,1)
            result=a.handle(rpc("tools/call",{"name":name,"arguments":{"permitId":"../owner_1"}}))["result"]
            self.assertTrue(result["isError"]);self.assertEqual(client.request.call_count,1)

    def test_actual_stdio_handshake_and_discovery_no_network(self):
        env={**os.environ,"POSTFORGE_API_URL":"https://workspace.example","POSTFORGE_API_TOKEN":"pf_"+"a"*43,"POSTFORGE_MCP_SCOPES":"status:read","POSTFORGE_MCP_ENABLE_WRITES":"0"}
        messages=[rpc("initialize",{"protocolVersion":"2025-11-25"}),{"jsonrpc":"2.0","method":"notifications/initialized"},rpc("tools/list",id=2)]
        run=subprocess.run([sys.executable,str(SCRIPT)],input="\n".join(json.dumps(v) for v in messages)+"\n",text=True,capture_output=True,env=env,timeout=10)
        self.assertEqual(run.returncode,0,run.stderr)
        replies=[json.loads(line) for line in run.stdout.splitlines()]
        self.assertEqual(len(replies),2);self.assertEqual(replies[1]["result"]["tools"][0]["name"],"postforge_status")

if __name__=="__main__":
    unittest.main()
