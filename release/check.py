"""Offline preflight. Work on a new, strictly allowlisted package copy."""
import json
from pathlib import Path
import re
import sys
import tempfile

import privacy
import rehearsal
from rehearsal import require

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import verify

ROOT = verify.ROOT


def stage(directory, source=ROOT):
    """Copy the three metadata files plus one flat module per TS source."""
    dist = source / "dist"
    require(dist.is_dir() and not dist.is_symlink(), "build the agent first")
    modules = {p.stem + ".js" for p in (source / "src").glob("*.ts")}
    require(len(modules) == 91 and all(re.fullmatch(r"[a-z0-9-]+\.js", m) for m in modules),
            "unexpected source list")
    require({p.name for p in dist.iterdir()} == modules, "unexpected build output")
    directory.mkdir(mode=0o700)
    (directory / "dist").mkdir()
    for name in sorted(verify.META | {"dist/" + m for m in modules}):
        path = source / name
        require(path.is_file() and not path.is_symlink(), "non-regular package entry")
        data = path.read_bytes()
        require(privacy.clean(data), "review package entry " + name)
        (directory / name).write_bytes(data)
    version, files = rehearsal.read_source(directory)
    require(version == verify.VERSION, "wrong package version")
    package = json.loads(files["package.json"])
    require(package["files"] == ["dist", "LICENSE"] and "prepublishOnly" in package["scripts"],
            "check the release manifest")
    return files


def preflight(work):
    verify.check_release()
    package = work / "package"
    require(not any(work.iterdir()), "expected an empty temporary directory")
    files = stage(package)
    output = work / "output"
    rehearsal.run(package, output)
    archive, = output.iterdir()
    require(verify.compare(archive) == len(files), "source mismatch")
    require(rehearsal.read_source(package)[1] == files, "release directory changed")
    print(f"OK: {len(files)} files match a clean compilation and the pinned npm archive.")
    return package, files


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ops-check-") as temp:
        preflight(Path(temp))
    print("Local checks only. No account access or external upload.")
