"""Inspect the npm client's requests at a disposable loopback registry.

This checks the client payload only. The real registry supplies publisher
information separately. No account credentials are used here.
"""

import base64
import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import threading
from urllib.parse import unquote


NAME = "@0ps/mcp"
FILE_COUNT = 92
HOST = "127.0.0.1"
FORBIDDEN = {
    "_npmuser", "npmuser", "maintainers", "maintainer", "contributors", "contributor",
    "authors", "author", "email", "publisher", "username", "fullname", "githead",
    "owner", "owners", "user", "users",
    "_from", "_where", "_resolved", "_location",
}
LOCAL = re.compile(
    r"file:/|(?:^|/)(?:home|users|tmp|root|private|var/folders)/"
    r"|(?<![a-z0-9])[a-z]:/|~/|^//|private-marker"
)
EMAIL = re.compile(r"[\w.+-]{1,64}@[\w.-]{1,250}\.[a-z]{2,63}\b")


def require(ok, reason):
    if not ok:
        raise SystemExit("STOP: " + reason)


def integrity(raw):
    return "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode("ascii")


def normalize(text):
    """Handle nested percent escapes and both path separators."""
    for _ in range(6):
        decoded = unquote(text)
        if decoded == text:
            return text.replace("\\", "/").casefold()
        text = decoded
    raise SystemExit("STOP: excessive URL encoding")


def check_metadata(value, roots):
    """Check all keys and string values, including nested lists."""
    if isinstance(value, dict):
        for key, item in value.items():
            require(normalize(key) not in FORBIDDEN, "unexpected metadata field")
            check_metadata(key, roots)
            check_metadata(item, roots)
    elif isinstance(value, list):
        for item in value:
            check_metadata(item, roots)
    elif isinstance(value, str):
        text = normalize(value)
        require(not LOCAL.search(text) and not any(root in text for root in roots),
                "local path in metadata")
        require(not EMAIL.search(text), "email in metadata")


def check_request(body, headers, version, raw, readme, roots, control=None):
    """Compare one captured PUT with the expected release and archive."""
    require(body["name"] == body["_id"] == NAME and body["access"] == "public",
            "unexpected package or access")
    require(body["dist-tags"] == {"latest": version}, "unexpected release tag")
    require(list(body["versions"]) == [version], "unexpected version set")
    info = body["versions"][version].copy()
    require(info["name"] == NAME and info["version"] == version
            and info["_id"] == f"{NAME}@{version}", "wrong manifest")
    require(info["dist"]["integrity"] == integrity(raw), "wrong metadata integrity")
    for obj in (body, info):
        if "readme" in obj:
            require(obj["readme"].strip() == readme.strip(), "unexpected README")

    # The archive control must reveal its own path. Only these exact values
    # are expected, and only on the version object of the control request.
    if control is not None:
        path = normalize(str(control))
        require(normalize(info.pop("_resolved", "")) == path, "missing archive path control")
        if "_from" in info:
            require(normalize(info.pop("_from")) == "file:" + path, "unexpected archive origin")

    filename = f"{NAME}-{version}.tgz"
    require(list(body["_attachments"]) == [filename], "wrong attachment set")
    attachment = body["_attachments"][filename].copy()
    require(attachment.pop("data") == base64.b64encode(raw).decode("ascii"),
            "different attachment bytes")
    require(attachment["length"] == len(raw), "wrong attachment size")

    # The exact base64 comparison above covers the binary payload. Inspect
    # every remaining field, including attachment names and extra metadata.
    metadata = {**body, "versions": {version: info}, "_attachments": {filename: attachment}}
    check_metadata(metadata, roots)
    for key, value in headers:
        if key.casefold() != "authorization":
            check_metadata({key: value}, roots)


def read_source(directory):
    """Accept only a clean release copy containing the three files and dist."""
    paths = list(directory.rglob("*"))
    require(all(not p.is_symlink() for p in paths), "unexpected symlink")
    require(all(p.is_file() or p == directory / "dist" for p in paths), "unexpected directory")
    files = {p.relative_to(directory).as_posix(): p.read_bytes() for p in paths if p.is_file()}
    expected = {"package.json", "README.md", "LICENSE"}
    require(len(files) == FILE_COUNT and expected <= files.keys(), "unexpected release file set")
    require(all(re.fullmatch(r"dist/[a-z0-9-]+\.js", p) for p in files.keys() - expected),
            "unexpected release path")
    require(len(files["README.md"]) <= 60_000, "oversized README")
    manifest = json.loads(files["package.json"])
    require(manifest["name"] == NAME and manifest["publishConfig"] == {"access": "public"},
            "unexpected release configuration")
    version = manifest["version"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "expected a stable version")
    return version, files


def check_archive(raw, files):
    remaining = {"package/" + name: data for name, data in files.items()}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as archive:
        for entry in archive:
            require(entry.isfile() and entry.name in remaining, "unexpected or repeated file")
            expected = remaining.pop(entry.name)
            require(entry.size == len(expected) and archive.extractfile(entry).read() == expected,
                    "archive content mismatch")
    require(not remaining, "missing archive files")


class Registry(http.server.BaseHTTPRequestHandler):
    """Keep requests in memory and never log their contents."""

    def log_message(self, *args):
        pass

    def respond(self, status, data):
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.respond(404, b'{"error":"not_found"}')

    def do_PUT(self):
        self.server.attempts += 1
        size = int(self.headers.get("Content-Length", "0"))
        if (self.client_address[0] != HOST or self.path.lower() != "/@0ps%2fmcp"
                or not 0 < size <= 2_200_000):
            self.send_error(400)
            return
        self.server.requests.append((self.rfile.read(size), self.headers.items()))
        self.respond(201, b'{"ok":true}')


def isolated_environment(work, port):
    address = f"{HOST}:{port}"
    url = f"http://{address}/"
    config = work / "config"
    config.write_text(
        f"registry={url}\n@0ps:registry={url}\n//{address}/:_authToken=loopback-stub\n",
        encoding="utf-8",
    )
    guard = work / "guard.cjs"
    guard.write_text("""
const net = require('node:net')
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (opts?.host !== '127.0.0.1' || Number(opts.port) !== %d) {
    require('node:fs').writeFileSync(__dirname + '/denied', '')
    throw new Error('Only the local rehearsal registry is allowed')
  }
  return connect.apply(this, args)
}
""" % port, encoding="utf-8")
    return {
        "HOME": str(work), "USERPROFILE": str(work), "TMPDIR": str(work),
        "PATH": os.environ["PATH"], "LANG": "C.UTF-8",
        "npm_config_userconfig": str(config), "npm_config_globalconfig": os.devnull,
        "npm_config_cache": str(work / "cache"), "npm_config_registry": url,
        "npm_config_update_notifier": "false", "npm_config_fund": "false",
        "npm_config_audit": "false", "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull, "NODE_OPTIONS": "--require=" + json.dumps(str(guard)),
    }


def check_result(result, version, raw):
    require(result["name"] == NAME and result["version"] == version
            and result["entryCount"] == FILE_COUNT and result["integrity"] == integrity(raw),
            "unexpected npm result")


def rehearse(directory, work, server, version, files, filename, roots):
    env = isolated_environment(work, server.server_port)
    env["GIT_CEILING_DIRECTORIES"] = str(directory.parent)

    def npm(*args):
        command = ["npm", *args, "--json", "--registry=" + env["npm_config_registry"],
                   "--ignore-scripts", "--fetch-retries=0", "--fetch-timeout=8000",
                   "--no-workspaces"]
        result = subprocess.run(command, cwd=directory, env=env, capture_output=True, timeout=35)
        require(not (work / "denied").exists(), "blocked non-test connection")
        require(result.returncode == 0, "local npm command failed")
        return json.loads(result.stdout)

    packed, = npm("pack", "--pack-destination=" + str(work))
    archive = work / filename
    raw = archive.read_bytes()
    check_result(packed, version, raw)
    check_archive(raw, files)
    require(server.attempts == 0, "unexpected PUT during pack")
    for source in ((".",), (), (str(archive),)):
        args = ("publish", *source, "--access=public", "--tag=latest")
        before = server.attempts
        check_result(npm(*args, "--dry-run"), version, raw)
        require(server.attempts == before, "unexpected PUT during dry run")
        check_result(npm(*args), version, raw)
        require(server.attempts == before + 1 and len(server.requests) == 1,
                "expected exactly one local PUT")
        body, headers = server.requests.pop()
        check_request(json.loads(body), headers, version, raw, files["README.md"].decode(),
                      roots, control=archive if source == (str(archive),) else None)
    return raw


def run(directory, out):
    """Write a single verified tarball after all three local checks pass."""
    directory = Path(directory).resolve()
    out = Path(out).resolve()
    require(not out.is_relative_to(directory), "output must be separate from release files")
    out.mkdir(parents=True, exist_ok=True)
    require(not any(out.iterdir()), "output directory must be empty")
    version, files = read_source(directory)
    filename = f"0ps-mcp-{version}.tgz"
    with tempfile.TemporaryDirectory(prefix="ops-rehearsal-") as temp:
        work = Path(temp).resolve()
        roots = tuple(normalize(str(p)) for p in (directory, out, work))
        check_metadata(json.loads(files["package.json"]), roots)
        with http.server.HTTPServer((HOST, 0), Registry) as server:
            server.attempts = 0
            server.requests = []
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                raw = rehearse(directory, work, server, version, files, filename, roots)
            finally:
                server.shutdown()
                worker.join()
    with (out / filename).open("xb") as output:
        output.write(raw)
    print("Local npm checks passed for both directory forms and the archive control.")
    print("The registry supplies publisher details separately. Account identity was not checked.")
