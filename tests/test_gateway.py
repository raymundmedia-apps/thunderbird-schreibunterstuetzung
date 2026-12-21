# SPDX-License-Identifier: MPL-2.0
import io
import json
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from wsgiref.util import setup_testing_defaults

from gateway import service

KEY = "test-key-not-a-credential"
CODE = "sh_" + "c" * 43
OTHER = "sh_" + "e" * 43
PARTS = [{"id": 0, "line": 2, "text": "Testt"}]
SUGGESTION = [{"id": 0, "text": "Test"}]


class RelayTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.database = str(Path(self.temp.name) / "quota.sqlite3")
        self.calls = []
        self.app = service.create_app(api_key=KEY, codes=[CODE, OTHER], database=self.database,
                                      daily_per_code=2, daily_total=3, provider=self.simulate_provider)

    def simulate_provider(self, *args):
        self.calls.append(args)
        return SUGGESTION

    def request(self, raw=None, code=CODE, method="POST", origin="", path="/v1/revise"):
        if raw is None:
            raw = json.dumps({"mode": "spelling", "parts": PARTS}).encode()
        environ = {}
        setup_testing_defaults(environ)
        environ.update(PATH_INFO=path, REQUEST_METHOD=method, CONTENT_TYPE="application/json",
                       CONTENT_LENGTH=str(len(raw)), HTTP_AUTHORIZATION="Bearer " + code, HTTP_ORIGIN=origin)
        environ["wsgi.input"] = io.BytesIO(raw)
        statuses = []
        output = b"".join(self.app(environ, lambda status, headers: statuses.append((status, dict(headers)))))
        status, headers = statuses[0]
        return int(status[:3]), headers, json.loads(output) if output else None

    def test_only_text_and_mode_reach_provider(self):
        status, headers, response = self.request()
        self.assertEqual((status, response), (200, {"parts": SUGGESTION}))
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(self.calls, [(KEY, "spelling", PARTS)])

    def test_invalid_code_origin_and_input_do_not_call_openai(self):
        self.assertEqual(self.request(code="sh_" + "x" * 43)[0], 401)
        self.assertEqual(self.request(origin="https://different.example")[0], 403)
        self.assertEqual(self.request(path="/other")[0], 404)
        self.assertEqual(self.request(raw=b'{"mode":"bad","parts":[]}')[0], 400)
        self.assertEqual(self.request(raw=b'{"mode":"rewrite","parts":[{"id":0,"line":0,"text":"a","subject":"s"}]}')[0], 400)
        self.assertEqual(self.request(raw=b"A" * (service.MAX_REQUEST_BYTES + 1))[0], 413)
        self.assertEqual(self.calls, [])

    def test_instruction_is_optional_and_validated_before_the_provider(self):
        instruction = "Bitte kürzer formulieren."
        raw = json.dumps({"mode": "rewrite", "parts": PARTS, "instruction": " " + instruction}).encode()
        status, _, response = self.request(raw=raw)
        self.assertEqual((status, response), (200, {"parts": SUGGESTION, "instruction_applied": True}))
        self.assertEqual(self.calls, [(KEY, "rewrite", PARTS, instruction)])
        invalid = json.dumps({"mode": "spelling", "parts": PARTS, "instruction": instruction}).encode()
        self.assertEqual(self.request(raw=invalid)[0], 400)
        self.assertEqual(len(self.calls), 1)

    def test_gecko_preflight_keeps_user_text_out_of_permission_check(self):
        url = "moz-extension://11111111-2222-4333-8444-555555555555"
        status, headers, response = self.request(method="OPTIONS", origin=url, code="")
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], url)
        self.assertIsNone(response)
        self.assertEqual(self.calls, [])

    def test_limits_are_atomically_reserved_for_concurrent_requests(self):
        with ThreadPoolExecutor(max_workers=8) as executor:
            statuses = sorted(executor.map(lambda _: self.request()[0], range(8)))
        self.assertEqual(statuses, [200] * 2 + [429] * 6)
        self.assertEqual(self.request(code=OTHER)[0], 200)
        self.assertEqual(self.request(code=OTHER)[0], 429)
        with sqlite3.connect(self.database) as connection:
            rows = connection.execute("SELECT code, count FROM requests").fetchall()
        self.assertEqual(sorted(count for _, count in rows), [1, 2])
        self.assertTrue(all(len(digest) == 64 for digest, _ in rows))

    def test_openai_responses_request_and_parsing(self):
        response = {"status": "completed", "output": [
            {"type": "message", "content": [{"type": "output_text", "text": json.dumps({"parts": SUGGESTION})}]}
        ]}
        with patch.object(service, "build_opener") as build_opener:
            client = build_opener.return_value.open
            client.return_value.__enter__.return_value = io.BytesIO(json.dumps(response).encode())
            self.assertEqual(service.revise_with_openai(KEY, "spelling", PARTS), SUGGESTION)
        request = client.call_args.args[0]
        body = json.loads(request.data)
        self.assertEqual(request.full_url, service.OPENAI_URL)
        self.assertEqual(request.get_header("Authorization"), "Bearer " + KEY)
        self.assertFalse(body["store"])
        self.assertEqual(body["model"], "gpt-6-luna")
        self.assertEqual(body["reasoning"], {"effort": "none"})
        self.assertEqual(body["text"]["format"]["type"], "json_schema")
        self.assertEqual(json.loads(body["input"]), PARTS)


if __name__ == "__main__":
    unittest.main()
