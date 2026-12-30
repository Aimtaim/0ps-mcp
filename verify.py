"""Rebuild only the TypeScript output and compare it with the pinned npm archive."""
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

ROOT = Path(__file__).resolve().parent / "device-agent"
VERSION = "0.4.70"
SRI = "sha512-KVhxRCLHY4XIPsX1ddVokii23D5aFYCaEMuIRqTPwjSC/n4MeDpklJOc5Ch6oZzmZa7EMZbDTjWJOL7nh6Z1+Q=="
META = {"LICENSE", "README.md", "package.json"}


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
    if len(files) != 92 or not META.issubset(files):
        raise ValueError("Expected 89 modules and 3 metadata files.")
    pkg = json.loads(files["package.json"])
    if pkg.get("name") != "@0ps/mcp" or pkg.get("version") != VERSION:
        raise ValueError("Unexpected name or release.")
    return files


def compare(archive, root=ROOT):
    published = verified_files(archive)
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
    parser.add_argument("archive", type=Path, help="Original @0ps/mcp@0.4.70 npm .tgz")
    try:
        count = compare(parser.parse_args().archive)
    except (ValueError, OSError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(f"FAIL: {exc}")
    print(f"OK: @0ps/mcp@{VERSION} matches SHA-512 and all {count} file contents.")
