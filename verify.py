"""Check release references and compare a clean TypeScript build with the pinned npm archive."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

from release.privacy import clean

ROOT = Path(__file__).resolve().parent / "device-agent"
VERSION = "0.4.76"
SRI = "sha512-gg9yIXH2XX0Dh0M03AmZzbBmDwOamXKdrLTdqEksT0IpAxd7zaWdySsZVjA2DOGHQ7c59sYrQnMTKBBdv6iK9A=="
META = {"LICENSE", "README.md", "package.json"}


def check_workflow_ref(event, ref):
    """Only main and a push of the exact stable release tag can verify a release."""
    number = r"(?:0|[1-9][0-9]*)"
    if not re.fullmatch(rf"{number}\.{number}\.{number}", VERSION):
        raise ValueError("Expected a stable release version.")
    if (event, ref) not in {
        ("push", "refs/heads/main"),
        ("workflow_dispatch", "refs/heads/main"),
        ("push", f"refs/tags/v{VERSION}"),
    }:
        raise ValueError("Unexpected workflow event or release reference.")


def check_package(package, label):
    if (not isinstance(package, dict) or package.get("name") != "@0ps/mcp"
            or package.get("version") != VERSION):
        raise ValueError(f"{label} must identify @0ps/mcp@{VERSION}.")


def check_release(root=ROOT):
    """Check the release pins without executing project code or contacting npm."""
    repo = root.parent
    check_package(json.loads((root / "package.json").read_bytes()), "package.json")
    lock = json.loads((root / "package-lock.json").read_bytes())
    check_package(lock, "package-lock.json")
    packages = lock.get("packages")
    check_package(packages.get("") if isinstance(packages, dict) else None,
                  'package-lock.json packages[""]')

    def check_pins(path, pins):
        text = path.read_text(encoding="utf-8")
        for label, pattern, expected in pins:
            if re.findall(pattern, text, re.MULTILINE) != [expected]:
                raise ValueError(f"{path.relative_to(repo)} must contain one matching {label}.")

    check_pins(root / "src/permissions.ts", [
        ("AGENT_VERSION", r'^export const AGENT_VERSION = "([^"]+)";$', VERSION),
    ])
    commands = [
        ("npm pack command", r"^[ \t]*npm pack(?: +--\S+)* +@0ps/mcp@(\S+)[ \t]*$", VERSION),
        ("archive command", r"^[ \t]*python3 verify\.py +0ps-mcp-(\S+)\.tgz[ \t]*$", VERSION),
    ]
    check_pins(repo / ".github/workflows/verify.yml", commands)
    # Only check the release references. The videos document an earlier version.
    for suffix in (".md", ".de.md"):
        check_pins(repo / ("SECURITY" + suffix), [
            ("package version", r"`@0ps/mcp@([^`\s]+)`", VERSION),
        ])
        check_pins(repo / ("README" + suffix), commands + [
            ("npm label", r"\[@0ps/mcp (\S+)", VERSION),
            ("npm link", r"https://www\.npmjs\.com/package/@0ps/mcp/v/([^\s)]+)", VERSION),
            ("metadata link", r"https://registry\.npmjs\.org/@0ps%2[Ff]mcp/([^\s)]+)", VERSION),
            ("checkout version", r"(?i:\bcheckout\b)[^\n\d]*(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)", VERSION),
            ("SHA-512 digest", r"^[ \t]*(sha512-\S+)[ \t]*$", SRI),
        ])


def verified_files(archive):
    data = archive.read_bytes()
    digest = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("ascii")
    if digest != SRI:
        raise ValueError("The npm archive does not match the recorded SHA-512 integrity.")
    files = {}
    # Read in memory. Never extract archive entries or execute the downloaded agent.
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for entry in tar:
            prefix, _, name = entry.name.partition("/")
            if (prefix != "package" or not entry.isfile() or name in files
                    or not (name in META or re.fullmatch(r"dist/[a-z0-9-]+\.js", name))):
                raise ValueError(f"Unexpected npm entry: {entry.name!r}")
            files[name] = tar.extractfile(entry).read()
    if len(files) != 94 or not META.issubset(files):
        raise ValueError("Expected 91 modules and 3 metadata files.")
    check_package(json.loads(files["package.json"]), "Archived package.json")
    return files


def check_privacy(files):
    """Scan package contents offline, without echoing matches or filenames."""
    if not all(clean(data) for data in files.values()):
        raise ValueError("A package file failed the privacy check.")


def compare(archive, root=ROOT):
    check_release(root)
    published = verified_files(archive)
    check_privacy(published)
    tsc = root / "node_modules/typescript/bin/tsc"
    if not tsc.is_file():
        raise ValueError("Run npm ci --ignore-scripts in device-agent first.")
    # Ignore any pre-existing dist directory, including stale output.
    with tempfile.TemporaryDirectory(prefix="0ps-check-") as temporary:
        output = Path(temporary)
        subprocess.run(["node", str(tsc), "-p", "tsconfig.json", "--outDir", str(output),
                        "--noEmitOnError", "--newLine", "lf"], cwd=root, check=True)
        rebuilt = {k: (root / k).read_bytes() for k in META}
        for path in output.rglob("*"):
            if path.is_symlink() or not path.is_file():
                raise ValueError("Unexpected compiler output: " + path.name)
            rebuilt["dist/" + path.name] = path.read_bytes()
        mismatch = sorted(k for k in published.keys() | rebuilt.keys()
                          if published.get(k) != rebuilt.get(k))
        if mismatch:
            raise ValueError("Missing, different or additional files: " + ", ".join(mismatch))
    return len(published)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help=f"Original @0ps/mcp@{VERSION} npm .tgz")
    try:
        count = compare(parser.parse_args().archive)
    except (ValueError, OSError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(f"FAIL: {exc}")
    print(f"OK: @0ps/mcp@{VERSION} matches SHA-512 and all {count} file contents.")
