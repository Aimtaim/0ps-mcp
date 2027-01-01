"""No network or credentials. Everything that can publish is replaced by a stub."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import shlex
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import check
import confirm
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

    def upload(self, terminal, replies):
        with patch.object(check, "preflight", return_value=(Path("isolated"), {})), \
                patch.object(p, "package_info", return_value=self.meta), \
                patch.object(p.rehearsal, "read_source", return_value=(p.VERSION, {})), \
                patch.object(p.sys, "stdin", Mock(isatty=lambda: terminal)), \
                patch.object(p.sys.stdout, "isatty", lambda: terminal, create=True), \
                patch.object(p, "npm", side_effect=replies) as npm, patch.object(p, "post") as post:
            try:
                p.publish(Path("."), self.confirm)
            finally:
                self.calls, self.checked = npm.call_args_list, post.call_count

    def test_second_factor_stops_without_a_terminal(self):
        replies = ["undefined", self.who, p.EMAIL + " (verified)", p.SecondFactor("EOTP")]
        with self.assertRaisesRegex(SystemExit, "terminal"):
            self.upload(False, replies)
        self.assertEqual((len(self.calls), self.checked), (4, 0))

    def test_second_factor_hands_the_same_upload_to_the_terminal_once(self):
        replies = ["undefined", self.who, p.EMAIL + " (verified)", p.SecondFactor("EOTP")]
        self.upload(True, replies + [""])
        first, second = self.calls[3:]
        self.assertEqual(first.args[-1], "--json")
        self.assertEqual(second.args, first.args[:-1])
        self.assertEqual((first.kwargs, second.kwargs), ({}, {"ask": True}))
        self.assertEqual(self.checked, 1)
        # What npm decides in the terminal is final. Nothing is tried a third time.
        with self.assertRaisesRegex(SystemExit, "did not succeed"):
            self.upload(True, replies + [SystemExit("STOP: npm publish did not succeed")])
        self.assertEqual((len(self.calls), self.checked), (5, 0))

    def test_npm_reports_a_second_factor_and_shares_the_terminal_only_on_request(self):
        def run(code, err=b"", out=b"", effect=None):
            return patch.object(p.subprocess, "run", side_effect=effect,
                                return_value=Mock(returncode=code, stderr=err, stdout=out))
        for err, out in ((b"npm error code EOTP", b""), (b"", b'{"error":{"code":"EOTP"}}')):
            with run(1, err, out) as started, self.assertRaises(p.SecondFactor):
                p.npm(Path("."), "publish", ".")
            options = started.call_args.kwargs
            self.assertEqual((options["capture_output"], options["timeout"]), (True, 65))
            self.assertLessEqual(set(options["env"]), {"GIT_CEILING_DIRECTORIES", "HOME", "PATH", "LANG"})
        with run(1, b"npm error code E403"), self.assertRaisesRegex(SystemExit, r"\(E403\)$") as stop:
            p.npm(Path("."), "profile", "get", "email")
        self.assertNotIsInstance(stop.exception, p.SecondFactor)
        with run(0, out=b" name \n"):
            self.assertEqual(p.npm(Path("."), "whoami"), "name")

        # On request npm owns the terminal, and the browser command it would
        # start is the helper. Its folder is gone when the command returns.
        found = {}

        def terminal(command, **options):
            folder = Path(options["env"]["PATH"].split(p.os.pathsep)[0])
            found.update(options=options, command=command, folder=folder,
                         scripts={item.name: item.read_text() for item in folder.iterdir()},
                         modes={item.stat().st_mode & 0o777 for item in folder.iterdir()})
            return Mock(returncode=found.get("code", 0))
        with patch.dict(p.os.environ, {"PATH": "/usr/bin", "npm_config_otp": "1"}), run(0, effect=terminal):
            self.assertEqual(p.npm(Path("."), "publish", ".", ask=True), "")
        options = found["options"]
        self.assertNotIn("capture_output", options)
        self.assertEqual(options["timeout"], 600)
        self.assertEqual(options["env"]["PATH"].split(p.os.pathsep)[1:], ["/usr/bin"])
        self.assertLessEqual(set(options["env"]), {"GIT_CEILING_DIRECTORIES", "HOME", "PATH", "LANG"})
        self.assertFalse([arg for arg in found["command"] if "browser" in arg])
        self.assertEqual((sorted(found["scripts"]), found["modes"]), (["open", "xdg-open"], {0o700}))
        line = found["scripts"]["xdg-open"].splitlines()
        helper = shlex.split(line[1])
        self.assertEqual((line[0], helper[0], helper[2:4], helper[5:]),
                         ("#!/bin/sh", "exec", ["-I", "-B"], [p.CONFIRM, "$1"]))
        self.assertEqual(Path(helper[4]), Path(confirm.__file__).resolve())
        self.assertFalse(found["folder"].exists())
        found["code"] = 1
        with run(0, effect=terminal), self.assertRaisesRegex(SystemExit, "did not succeed$") as stop:
            p.npm(Path("."), "publish", ".", ask=True)
        self.assertNotIsInstance(stop.exception, p.SecondFactor)
        self.assertFalse(found["folder"].exists())

    def test_helper_shows_only_an_address_of_the_expected_site(self):
        address = p.CONFIRM + "auth/cli/0b1e6a52-7c1f-4f0a-9d3e-5a2b8c4d6e7f"
        with TemporaryDirectory() as temp:
            screen = Path(temp) / "screen"
            self.assertEqual(confirm.main([p.CONFIRM, address], str(screen)), 0)
            self.assertEqual(screen.read_text().count(address + "\n"), 1)
            screen.unlink()
            for args in ([address], [p.CONFIRM, address, "extra"],
                         [p.CONFIRM, "https://example.invalid/auth/cli/1"],
                         [p.CONFIRM, address + "\x1b[2J"], [p.CONFIRM, address + " x"],
                         [p.CONFIRM, address + "\n"], [p.CONFIRM, p.CONFIRM + "a" * 400],
                         ["", "file:///etc/hostname"]):
                with self.subTest(args=args[-1][-12:]):
                    self.assertEqual(confirm.main(args, str(screen)), 2)
                    self.assertFalse(screen.exists())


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
            for n in range(91):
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
