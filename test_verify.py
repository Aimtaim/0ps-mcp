"""Offline regression tests for the release references checked by verify.py."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import verify


class WorkflowTests(unittest.TestCase):
    def test_main_and_matching_release_tag(self):
        verify.check_workflow_ref("push", "refs/heads/main")
        verify.check_workflow_ref("workflow_dispatch", "refs/heads/main")
        verify.check_workflow_ref("push", "refs/tags/v" + verify.VERSION)
        with patch.object(verify, "VERSION", "10.0.123"):
            verify.check_workflow_ref("push", "refs/tags/v10.0.123")

    def test_unrelated_events_branches_and_lookalike_tags(self):
        tag = "refs/tags/v" + verify.VERSION
        for event, ref in [
            ("pull_request", "refs/heads/main"),
            ("workflow_dispatch", tag),
            ("workflow_dispatch", "refs/heads/develop"),
            ("push", "refs/heads/v" + verify.VERSION),
            ("push", "refs/tags/" + verify.VERSION),
            ("push", tag + "-rc.1"),
            ("push", tag + "+build"),
            ("push", tag + "/extra"),
            ("push", tag + "\n"),
        ]:
            with self.subTest(event=event, ref=ref), self.assertRaises(ValueError):
                verify.check_workflow_ref(event, ref)
        with patch.object(verify, "VERSION", "1.2.3"), self.assertRaises(ValueError):
            verify.check_workflow_ref("push", "refs/tags/v1.2.30")

    def test_even_matching_tags_require_a_stable_version(self):
        for version in ("01.2.3", "1.02.3", "1.2.03", "1.2", "1.2.3.4", "1.2.3-rc.1", "1.2.3+build"):
            with self.subTest(version=version), patch.object(verify, "VERSION", version):
                with self.assertRaises(ValueError):
                    verify.check_workflow_ref("push", "refs/tags/v" + version)


class PrivacyTests(unittest.TestCase):
    def test_clean_package_and_synthetic_marker(self):
        verify.check_privacy({"README.md": b"See https://0ps.ch", "dist/app.js": b"export {}"})
        marker = b"fixture" + b"@" + b"private.invalid"
        for name in ["README.md", "dist/app.js"]:
            with self.subTest(name=name), self.assertRaises(ValueError) as err:
                verify.check_privacy({"LICENSE": b"Apache-2.0", name: marker})
            self.assertEqual(str(err.exception), "A package file failed the privacy check.")

    def test_reject_before_compilation(self):
        with patch.object(verify, "check_release"), patch.object(verify, "verified_files",
                return_value={"package.json": b"fixture" + b"%40" + b"private.invalid"}), \
                self.assertRaisesRegex(ValueError, "privacy check"):
            verify.compare(Path("synthetic.tgz"))


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name)
        self.root = self.repo / "device-agent"
        (self.root / "src").mkdir(parents=True)
        version = verify.VERSION
        package = {"name": "@0ps/mcp", "version": version}
        self.manifest = self.root / "package.json"
        self.manifest.write_text(json.dumps(package), encoding="utf-8")
        self.lock = self.root / "package-lock.json"
        self.lock.write_text(json.dumps({**package, "packages": {"": package}}), encoding="utf-8")
        self.permissions = self.root / "src/permissions.ts"
        self.permissions.write_text(f'export const AGENT_VERSION = "{version}";\n', encoding="utf-8")
        commands = (f"  npm pack --ignore-scripts --registry=https://registry.npmjs.org/ @0ps/mcp@{version}\n"
                    f"  python3 verify.py 0ps-mcp-{version}.tgz\n")
        self.workflow = self.repo / ".github/workflows/verify.yml"
        self.workflow.parent.mkdir(parents=True)
        self.workflow.write_text("run: |\n" + commands, encoding="utf-8")
        self.readmes = []
        self.guides = []
        for suffix, checkout in ((".md", "checkout of the"), (".de.md", "Checkout von Version")):
            guide = self.repo / ("SECURITY" + suffix)
            guide.write_text(f"`@0ps/mcp@{version}`\n", encoding="utf-8")
            self.guides.append(guide)
            readme = self.repo / ("README" + suffix)
            readme.write_text(
                f"[@0ps/mcp {version} npm](https://www.npmjs.com/package/@0ps/mcp/v/{version})\n"
                f"{checkout} {version}. Video v0.4.68. Node.js 22.19.0.\n"
                f"{commands}[npm](https://registry.npmjs.org/@0ps%2Fmcp/{version})\n"
                f"{verify.SRI}\n", encoding="utf-8")
            self.readmes.append(readme)

    def reject(self, path, changed):
        original = path.read_bytes()
        try:
            path.write_text(changed, encoding="utf-8")
            with self.assertRaises(ValueError) as error:
                verify.check_release(self.root)
            self.assertIn(path.name, str(error.exception))
        finally:
            path.write_bytes(original)

    def test_matching_release_with_older_demo(self):
        verify.check_release(self.root)

    def test_each_version_reference_is_required(self):
        paths = [self.manifest, self.lock, self.permissions, self.workflow, *self.guides, *self.readmes]
        for path in paths:
            parts = path.read_text(encoding="utf-8").split(verify.VERSION)
            self.assertGreater(len(parts), 1)
            for index in range(1, len(parts)):
                with self.subTest(file=path.name, reference=index):
                    self.reject(path, verify.VERSION.join(parts[:index]) + "0.0.0"
                                + verify.VERSION.join(parts[index:]))

    def test_missing_lock_root_and_wrong_package(self):
        lock = json.loads(self.lock.read_bytes())
        del lock["packages"][""]
        self.reject(self.lock, json.dumps(lock))
        manifest = json.loads(self.manifest.read_bytes())
        manifest["name"] = "@example/other"
        self.reject(self.manifest, json.dumps(manifest))

    def test_missing_duplicate_or_stale_digest(self):
        stale = verify.SRI[:7] + ("A" if verify.SRI[7] != "A" else "B") + verify.SRI[8:]
        for path in self.readmes:
            text = path.read_text(encoding="utf-8")
            for replacement in ("", verify.SRI + "\n" + verify.SRI, stale):
                with self.subTest(file=path.name, length=len(replacement)):
                    self.reject(path, text.replace(verify.SRI, replacement))

    def test_compare_checks_docs_before_opening_archive(self):
        for path in self.readmes:
            text = path.read_text(encoding="utf-8")
            path.write_text(text.replace(verify.SRI, "sha512-outdated"), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "SHA-512 digest"):
            verify.compare(self.repo / "missing.tgz", self.root)


if __name__ == "__main__":
    unittest.main()
