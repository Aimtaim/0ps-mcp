"""Synthetic checks for the loopback registry. No npm or network is needed."""

import base64
import io
import json
from pathlib import Path
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import quote

import rehearsal


VERSION = "1.2.3"
NAME = rehearsal.NAME
FILE = f"{NAME}-{VERSION}.tgz"
README = "Example package"
RAW = b"synthetic archive"
ROOT = "/build/synthetic"


def payload(raw=RAW):
    return {
        "_id": NAME,
        "name": NAME,
        "access": "public",
        "dist-tags": {"latest": VERSION},
        "versions": {VERSION: {
            "_id": f"{NAME}@{VERSION}",
            "name": NAME,
            "version": VERSION,
            "dist": {"integrity": rehearsal.integrity(raw)},
            "readme": README,
        }},
        "_attachments": {FILE: {
            "data": base64.b64encode(raw).decode("ascii"),
            "length": len(raw),
            "content_type": "application/octet-stream",
        }},
    }


def check(body, headers=(), control=None):
    rehearsal.check_request(body, headers, VERSION, RAW, README, (ROOT,), control)


class PayloadTests(unittest.TestCase):
    def test_only_authorization_is_excluded(self):
        check(payload(), [("AUTHORIZATION", "/tmp/ignored")])
        for header in [("Email", "test"), ("X-Extra", "/tmp/example"),
                       ("X-Extra", "first%40example.test"), ("X-%2Fhome%2Fdemo", "abc")]:
            with self.subTest(header=header), self.assertRaises(SystemExit):
                check(payload(), [("X-Extra", "ok"), header])

    def test_nested_fields_are_forbidden_even_if_empty(self):
        for field in ["gitHead", "AUTHOR", "_npmUser", "maintainers", "contributors",
                      "email", "publisher", "_from", "_where", "_resolved", "_location",
                      "%5Fres%6Flved", "git%2548ead"]:
            body = payload()
            body["versions"][VERSION]["nested"] = [{"another": [{field: None}]}]
            with self.subTest(field=field), self.assertRaises(SystemExit):
                check(body)

    def test_attachment_metadata_is_scanned_recursively(self):
        for value in [{"_npmUser": {}}, [{"author": "sample"}], "demo@example.test",
                      {"data": "%2Ftmp%2Fsample"}, {"/home/example": "value"}]:
            body = payload()
            body["_attachments"][FILE]["note"] = value
            with self.subTest(value=value), self.assertRaises(SystemExit):
                check(body)

    def test_private_locations_in_values_and_keys(self):
        for path in ["/home/demo/work", "/Users/sample", r"C:\Users\demo\work",
                     r"\\machine\share\build", "file:///build/test", ROOT + "/dist"]:
            for value in (path, quote(path, safe=""), quote(quote(path, safe=""), safe="")):
                with self.subTest(path=value), self.assertRaises(SystemExit):
                    check({**payload(), "extra": [value]})
                with self.subTest(key=value), self.assertRaises(SystemExit):
                    check({**payload(), value: "sample"})

    def test_archive_control_is_narrow(self):
        path = Path(ROOT) / "sample.tgz"
        body = payload()
        version = body["versions"][VERSION]
        with self.assertRaises(SystemExit):
            check(body, control=path)
        version.update(_resolved=str(path), _from="file:" + str(path))
        check(body, control=path)
        with self.assertRaises(SystemExit):
            check(body)
        with self.assertRaises(SystemExit):
            check(body, control=path.with_name("another.tgz"))
        version["extra"] = [{"_resolved": str(path)}]
        with self.assertRaises(SystemExit):
            check(body, control=path)

    def test_tag_version_bytes_and_integrity_must_match(self):
        for key, value in {
            "dist-tags": {"latest": VERSION, "extra": VERSION},
            "versions": {VERSION: {}, "2.0.0": {}},
            "_attachments": {FILE: {}, "other.tgz": {}},
        }.items():
            with self.subTest(key=key), self.assertRaises(SystemExit):
                check({**payload(), key: value})
        for field, value in [("version", "2.0.0"), ("dist", {"integrity": "wrong"}),
                             ("_id", "other"), ("readme", "changed")]:
            body = payload()
            body["versions"][VERSION][field] = value
            with self.subTest(field=field), self.assertRaises(SystemExit):
                check(body)
        body = payload()
        body["_attachments"][FILE]["data"] = base64.b64encode(RAW[::-1]).decode("ascii")
        with self.assertRaises(SystemExit):
            check(body)


class RehearsalTests(unittest.TestCase):
    def simulate(self, unexpected_put=False):
        """Drive the production command sequence with a synthetic npm process."""
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            server = SimpleNamespace(attempts=0, requests=[], server_port=12345)
            files = {"README.md": README.encode()}
            filename = f"0ps-mcp-{VERSION}.tgz"
            archive = work / filename
            with tarfile.open(archive, "w:gz") as tar:
                item = tarfile.TarInfo("package/README.md")
                item.size = len(files["README.md"])
                tar.addfile(item, io.BytesIO(files["README.md"]))
            raw = archive.read_bytes()
            result = {"name": NAME, "version": VERSION, "entryCount": rehearsal.FILE_COUNT,
                      "integrity": rehearsal.integrity(raw)}
            calls = []

            def fake_npm(command, *, env, **kwargs):
                self.assertIn("--ignore-scripts", command)
                self.assertIn("--registry=http://127.0.0.1:12345/", command)
                self.assertIn("--require=", env["NODE_OPTIONS"])
                self.assertNotIn("NPM_TOKEN", env)
                if command[1] == "pack":
                    return SimpleNamespace(returncode=0, stdout=json.dumps([result]))
                self.assertEqual(command[1], "publish")
                source = None if command[2].startswith("--") else command[2]
                dry = "--dry-run" in command
                calls.append((source, dry))
                if not dry or unexpected_put:
                    body = payload(raw)
                    if source == str(archive):
                        body["versions"][VERSION]["_resolved"] = source
                    server.attempts += 1
                    server.requests.append((json.dumps(body), []))
                return SimpleNamespace(returncode=0, stdout=json.dumps(result))

            with patch.object(rehearsal.subprocess, "run", side_effect=fake_npm):
                actual = rehearsal.rehearse(work, work, server, VERSION, files, filename, ())
            self.assertEqual(actual, raw)
            self.assertEqual(calls, [(source, dry) for source in (".", None, str(archive))
                                     for dry in (True, False)])
            self.assertEqual(server.attempts, 3)

    def test_both_directory_forms_and_archive_control(self):
        self.simulate()

    def test_unexpected_dry_run_put_fails(self):
        with self.assertRaisesRegex(SystemExit, "unexpected PUT during dry run"):
            self.simulate(unexpected_put=True)


if __name__ == "__main__":
    unittest.main()
