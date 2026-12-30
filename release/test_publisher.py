"""No network or credentials. Everything that can publish is replaced by a stub."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import check
import privacy
import publisher as p


class PublisherTests(unittest.TestCase):
    def setUp(self):
        self.who = "test-owner"
        self.project = {"name": self.who, "email": p.EMAIL}
        self.meta = {"name": p.NAME, "maintainers": [self.project.copy()],
                     "versions": {"0.1.0": {}}, "dist-tags": {"latest": "0.1.0", "pilot": "0.0.1"}}
        self.info = {"name": p.NAME, "version": p.VERSION, "dist": {"integrity": p.verify.SRI},
                     "maintainers": [self.project.copy()], "_npmUser": self.project.copy(),
                     "_npmOperationalInternal": {"tmp": f"tmp/mcp_{p.VERSION}_1234567890000_0.123"}}
        self.confirm = p.NAME + "@" + p.VERSION
        with_output = redirect_stdout(StringIO())
        with_output.__enter__()
        self.addCleanup(with_output.__exit__, None, None, None)

    def metadata(self):
        p.public_metadata(self.meta, self.info, self.who, self.meta["dist-tags"])

    def test_post_rejects_changed_contact_and_wrong_storage_path(self):
        self.metadata()
        for entry in (self.meta["maintainers"][0], self.info["maintainers"][0], self.info["_npmUser"]):
            with patch.dict(entry, email="unexpected@example.test"), self.assertRaises(SystemExit):
                self.metadata()
        for key in ("tmp/unexpected", "/tmp/local", "tmp/mcp_0.1.0_1234567890000_0.123"):
            with patch.dict(self.info["_npmOperationalInternal"], tmp=key), self.assertRaises(SystemExit):
                self.metadata()
        for key in ("_from", "_where", "_resolved", "_location"):
            with patch.dict(self.info, {key: "relative"}), self.assertRaises(SystemExit):
                self.metadata()

    def test_old_listing_does_not_determine_current_identity(self):
        self.meta["maintainers"][0]["email"] = "old@example.test"
        with patch.object(p, "npm", side_effect=["undefined", self.who, p.EMAIL + " (verified)"]):
            self.assertEqual(p.account(Path("."), self.meta), self.who)
        for replies in [["undefined", "another"], ["undefined", self.who, p.EMAIL],
                        ["undefined", self.who, "other@example.test (verified)"],
                        ["https://example.invalid/"]]:
            with patch.object(p, "npm", side_effect=replies), self.assertRaises(SystemExit):
                p.account(Path("."), self.meta)

    def test_403_stops_before_any_upload(self):
        with patch.object(check, "preflight", return_value=(Path("."), {})), \
                patch.object(p, "package_info", return_value=self.meta), \
                patch.object(p, "npm", side_effect=["undefined", self.who, SystemExit("E403")]) as npm, \
                self.assertRaisesRegex(SystemExit, "E403"):
            p.publish(Path("."), self.confirm)
        self.assertEqual([c.args[1] for c in npm.call_args_list], ["config", "whoami", "profile"])

    def test_wrong_release_stops_before_any_network_call(self):
        with patch.object(check, "preflight") as preflight, patch.object(p, "npm") as npm, \
                patch.object(p, "package_info") as registry, self.assertRaises(SystemExit):
            p.publish(Path("."), "wrong@0.0.1")
        for fn in (preflight, registry, npm):
            fn.assert_not_called()
        self.meta["versions"][p.VERSION] = {}
        with self.assertRaises(SystemExit):
            p.pending(self.meta)

    def test_mock_release_only_uses_checked_directory_once(self):
        pkg = Path("isolated")
        replies = ["undefined", self.who, p.EMAIL + " (verified)",
                   json.dumps({"name": p.NAME, "version": p.VERSION, "integrity": p.verify.SRI})]
        with patch.object(check, "preflight", return_value=(pkg, {})), \
                patch.object(p, "package_info", return_value=self.meta), \
                patch.object(p.rehearsal, "read_source", return_value=(p.VERSION, {})), \
                patch.object(p, "npm", side_effect=replies) as npm, patch.object(p, "post") as post:
            p.publish(Path("."), self.confirm)
        self.assertEqual(len(npm.call_args_list), 4)
        self.assertEqual(npm.call_args.args[:3], (pkg, "publish", "."))
        post.assert_called_once_with(self.meta, self.who, {"latest": p.VERSION, "pilot": "0.0.1"})

    def test_tampering_stops_before_upload(self):
        with patch.object(check, "preflight", return_value=(Path("."), {})), \
                patch.object(p, "package_info", return_value=self.meta), \
                patch.object(p.rehearsal, "read_source", return_value=(p.VERSION, {"extra": b""})), \
                patch.object(p, "npm", side_effect=["undefined", self.who, p.EMAIL + " (verified)"]) as npm, \
                self.assertRaises(SystemExit):
            p.publish(Path("."), self.confirm)
        self.assertEqual(npm.call_count, 3)


class FileTests(unittest.TestCase):
    def test_unexpected_addresses_paths_and_secrets(self):
        self.assertTrue(privacy.clean(b"name@example.test"))
        self.assertTrue(privacy.clean(p.EMAIL.encode()))
        for data in (b"test@sample.invalid", b"%252Fhome%252Fsample%252Fdemo",
                     b"/Users/" + b"demo/work", b"C:" + b"\\Users\\sample\\work",
                     b'password = "' + b"x" * 14 + b'"', b"npm_" + b"x" * 36,
                     b"https://" + b"test:example" + b"@example.invalid/"):
            with self.subTest(case=data[:3]):
                self.assertFalse(privacy.clean(data))

    def test_reject_unexpected_files_and_symlinks(self):
        with TemporaryDirectory() as temp:
            src = Path(temp)
            (src / "src").mkdir()
            (src / "dist").mkdir()
            for n in range(89):
                (src / "src" / f"a{n}.ts").touch()
                (src / "dist" / f"a{n}.js").touch()
            for item in check.verify.META:
                (src / item).touch()
            (src / "dist/.unexpected").touch()
            with self.assertRaisesRegex(SystemExit, "unexpected build"):
                check.stage(src / "first", src)
            (src / "dist/.unexpected").unlink()
            (src / "dist/a1.js").unlink()
            (src / "dist/a1.js").symlink_to("a2.js")
            with self.assertRaisesRegex(SystemExit, "non-regular"):
                check.stage(src / "second", src)
