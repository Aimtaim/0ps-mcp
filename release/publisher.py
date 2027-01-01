"""Maintainer commands for @0ps/mcp. Defaults to read-only account checks."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import urllib.request

import check
import privacy
import rehearsal
from rehearsal import require
import verify

REGISTRY = "https://registry.npmjs.org/"
PACKAGE = REGISTRY + "@0ps%2fmcp"
VERSION = verify.VERSION
NAME = rehearsal.NAME
EMAIL = "npm@0ps.ch"
CONFIRM = "https://www.npmjs.com/"


class SecondFactor(SystemExit):
    """npm turned a command down until a person confirms a second factor."""


def npm(directory, *args, ask=False):
    # Never echo a profile response, token, HTTP header or npm diagnostic.
    command = ["npm", *args, "--registry=" + REGISTRY, "--fetch-retries=0", "--no-update-notifier"]
    env = {"GIT_CEILING_DIRECTORIES": str(directory.parent),
           **{k: os.environ[k] for k in ("HOME", "PATH", "LANG") if k in os.environ}}
    if not ask:
        result = subprocess.run(command, cwd=directory, env=env, timeout=65, capture_output=True)
        if result.returncode:
            if b"EOTP" in result.stderr + result.stdout:
                raise SecondFactor("STOP: npm " + args[0] + " needs a second factor")
            reason = " (E403)" if b"E403" in result.stderr else ""
            raise SystemExit("STOP: npm " + args[0] + " did not succeed" + reason)
        return result.stdout.decode().strip()
    # npm gets the terminal for this one command. It asks for a second factor
    # only there. It prints the address to confirm with the identifier hidden
    # and offers to start the system's browser command. npm 11 ignores a
    # configured browser, so that command is replaced on the search path:
    # confirm.py shows the address on the terminal and needs no display.
    helper = [sys.executable, "-I", "-B", str(Path(__file__).resolve().with_name("confirm.py")), CONFIRM]
    with tempfile.TemporaryDirectory(prefix="ops-confirm-") as folder:
        for name in ("xdg-open", "open"):
            stand_in = Path(folder) / name
            stand_in.write_text("#!/bin/sh\nexec " + shlex.join(helper) + ' "$1"\n', encoding="utf-8")
            stand_in.chmod(0o700)
        env["PATH"] = folder + os.pathsep + env.get("PATH", "")
        result = subprocess.run(command, cwd=directory, env=env, timeout=600)
    if result.returncode:
        raise SystemExit("STOP: npm " + args[0] + " did not succeed")
    return ""


def read(url, limit):
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
    with urllib.request.urlopen(request, timeout=20) as response:
        require(response.url == url, "unexpected registry redirect")
        data = response.read(limit + 1)
        require(len(data) <= limit, "unexpected response size")
        return data


def package_info():
    doc = json.loads(read(PACKAGE, 16 * 1024 * 1024))
    require(doc["name"] == NAME, "wrong registry package")
    return doc


def owner(meta):
    entries = meta.get("maintainers")
    require(isinstance(entries, list) and len(entries) == 1
            and re.fullmatch(r"[a-z0-9][a-z0-9._-]*", entries[0]["name"]),
            "expected exactly one package owner")
    return entries[0]


def account(directory, meta):
    require(npm(directory, "config", "get", "@0ps:registry") in ("undefined", REGISTRY),
            "unexpected scoped registry")
    person = owner(meta)
    require(npm(directory, "whoami") == person["name"], "publisher and owner differ")
    print("Signed-in npm user matches the sole owner.", flush=True)
    # Old releases can retain an earlier address. Never treat it as proof of
    # the CURRENT profile, and never infer verification from a login alone.
    if person.get("email") != EMAIL:
        print("The existing public listing still has a different contact.", flush=True)
    require(npm(directory, "profile", "get", "email") == EMAIL + " (verified)",
            "unexpected or unverified account email")
    print("Verified account email matches the project address.")
    return person["name"]


def pending(meta):
    current = meta["dist-tags"]["latest"]
    require(VERSION not in meta["versions"], "version already published")
    require(current in meta["versions"] and re.fullmatch(r"\d+\.\d+\.\d+", current)
            and tuple(map(int, VERSION.split("."))) > tuple(map(int, current.split("."))),
            "latest would not advance")
    return dict(meta["dist-tags"], latest=VERSION)


def public_metadata(meta, info, who, expected_tags):
    require(meta["name"] == NAME and meta["dist-tags"] == expected_tags, "unexpected package tags")
    require(info["name"] == NAME and info["version"] == VERSION, "wrong public version")
    require(info["dist"]["integrity"] == verify.SRI, "registry integrity mismatch")
    for entry in (owner(meta), owner(info), info["_npmUser"]):
        require(entry == {"name": who, "email": EMAIL},
                "review the published contact details privately")
    # Isolate this version from historical records, then inspect additional
    # fields as well as the known public publisher and owner details.
    remainder = dict(info)
    del remainder["_npmUser"], remainder["maintainers"]
    # npm adds a relative object key to this one field. It must not be a
    # local filesystem path. Check its exact shape, including the version.
    if "_npmOperationalInternal" in remainder:
        internal = dict(remainder["_npmOperationalInternal"])
        if "tmp" in internal:
            require(re.fullmatch(r"tmp/mcp_" + re.escape(VERSION) + r"_[0-9]{13}_0\.[0-9]{1,24}",
                                 internal.pop("tmp")), "unknown npm storage key")
        remainder["_npmOperationalInternal"] = internal
    rehearsal.check_metadata(remainder, ())
    require(privacy.clean(json.dumps(info, ensure_ascii=False).encode()),
            "review published metadata privately")


def post(meta, who, expected_tags):
    public_metadata(meta, meta["versions"][VERSION], who, expected_tags)
    require(meta["readme"].strip() == (verify.ROOT / "README.md").read_text(encoding="utf-8").strip(),
            "published README is missing, changed or truncated")
    for label in ("latest", VERSION):
        info = json.loads(read(PACKAGE + "/" + label, 1024 * 1024))
        public_metadata(meta, info, who, expected_tags)
    url = REGISTRY + "@0ps/mcp/-/mcp-" + VERSION + ".tgz"
    require(info["dist"]["tarball"] == url, "wrong download URL")
    raw = read(url, 3 * 1024 * 1024)
    require(rehearsal.integrity(raw) == verify.SRI, "different download")
    with tempfile.TemporaryDirectory() as temp:
        archive = Path(temp) / "release.tgz"
        archive.write_bytes(raw)
        require(verify.compare(archive) == rehearsal.FILE_COUNT, "different public build")
        for data in verify.verified_files(archive).values():
            require(privacy.clean(data), "inspect the downloaded files privately")
        subprocess.run(["node", str(Path(__file__).resolve().with_name("signature.mjs")), str(archive)],
                       input=json.dumps(info).encode(), cwd=verify.ROOT, check=True,
                       capture_output=True, timeout=15)
    print("OK: public contacts, version metadata, npm signature, archive and source verified.")


def publish(work, confirmation):
    require(confirmation == NAME + "@" + VERSION, "confirm the exact release")
    package, files = check.preflight(work)
    meta = package_info()
    tags = pending(meta)
    who = account(work, meta)
    # A path to an archive can disclose the build location. Use exactly the
    # directory form exercised by the offline rehearsal, outside the checkout.
    require(rehearsal.read_source(package)[1] == files, "package changed since rehearsal")
    print("Starting a single upload. If interrupted, check npm before retrying.", flush=True)
    upload = ("publish", ".", "--access=public", "--tag=latest", "--ignore-scripts",
              "--no-workspaces", "--provenance=false")
    try:
        receipt = json.loads(npm(package, *upload, "--json"))
        require(receipt["name"] == NAME and receipt["version"] == VERSION
                and receipt["integrity"] == verify.SRI, "check the live release before continuing")
    except SecondFactor:
        # npm turned the attempt down before it took the archive, so the next
        # one is still a single upload. Only a person at a terminal can confirm
        # it. Without the receipt, the checks below compare the public version.
        require(sys.stdin.isatty() and sys.stdout.isatty(),
                "npm asks for a second factor. Run this command in a terminal")
        print("npm asks for a second factor and takes over the terminal for the upload.\n"
              "Press ENTER when npm offers to open the browser. The address to confirm appears then.",
              flush=True)
        npm(package, *upload, ask=True)
    print("npm accepted the upload. Checking the published version.", flush=True)
    post(package_info(), who, tags)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--post", action="store_true", help="verify the current public release")
    modes.add_argument("--publish", metavar="PACKAGE@VERSION", help="perform a real public upload")
    args = parser.parse_args()
    verify.check_release()
    with tempfile.TemporaryDirectory(prefix="ops-release-") as temp:
        work = Path(temp)
        if args.publish is not None:
            publish(work, args.publish)
        else:
            meta = package_info()
            if args.post:
                post(meta, owner(meta)["name"], dict(meta["dist-tags"], latest=VERSION))
            else:
                pending(meta)
                account(work, meta)
                print("Read-only checks complete. Nothing was published.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("STOP: incomplete verification. Check the registry before taking any further action.")
