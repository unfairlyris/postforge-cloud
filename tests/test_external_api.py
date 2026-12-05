import importlib.util
import io
import json
import pathlib
import unittest
import urllib.error
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("postforge_api", pathlib.Path(__file__).resolve().parents[1] / "connectors" / "postforge-api.py")
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)

class ExternalClientTest(unittest.TestCase):
    def setUp(self):
        self.token = "pf_" + "a" * 43
        self.opener = Mock()
        self.opener.open.side_effect = lambda *a, **k: io.BytesIO(b'{"accepted":true}')
        self.client = api.Client("https://workspace.example", self.token, self.opener)

    def test_routes_and_header(self):
        self.client.request("posts", page=2)
        req = self.opener.open.call_args.args[0]
        self.assertEqual(req.full_url, "https://workspace.example/api/v1/posts?page=2")
        self.assertEqual(req.get_header("Authorization"), "Bearer " + self.token)
        self.assertEqual(self.opener.open.call_args.kwargs["timeout"], 15)
        self.client.request("schedule-context", post_id="post_1")
        self.assertTrue(self.opener.open.call_args.args[0].full_url.endswith("?postId=post_1"))

    def test_writes_require_key_no_retry(self):
        with self.assertRaises(api.ClientError):
            self.client.request("create-draft", payload={"title":"Test"})
        self.opener.open.assert_not_called()
        self.client.request("create-draft", payload={"title":"Test","madeForKids":False}, idempotency_key="fixture_123")
        req = self.opener.open.call_args.args[0]
        self.assertEqual(req.get_method(), "POST")
        self.assertEqual(req.get_header("Idempotency-key"), "fixture_123")
        self.assertEqual(json.loads(req.data)["title"], "Test")
        self.opener.open.side_effect = urllib.error.URLError("lost")
        with self.assertRaises(api.ClientError):
            self.client.request("request-schedule", payload={}, idempotency_key="fixture_123")
        self.assertEqual(self.opener.open.call_count, 2)

    def test_origin_redirect_and_error_redaction(self):
        for origin in ["http://workspace.example", "https://a:b@workspace.example", "https://workspace.example/x", "https://workspace.example?token=x"]:
            with self.assertRaises(api.ClientError):
                api.Client(origin, self.token)
        self.assertIsNone(api.NoRedirect().redirect_request(None, None, 302, "", {}, "https://other.example"))
        self.opener.open.side_effect = urllib.error.HTTPError("https://workspace.example", 429, "", {}, io.BytesIO(json.dumps({"error": self.token, "code":"quota_exhausted"}).encode()))
        with self.assertRaisesRegex(api.ClientError, "^HTTP 429 \\(quota_exhausted\\)$"):
            self.client.request("status")

if __name__ == "__main__":
    unittest.main()
