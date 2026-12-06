"""Create an immutable Windows media candidate ZIP from a verified owned build."""
import hashlib
import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path

project = Path(__file__).resolve().parents[2]
stage = Path(sys.argv[1]).resolve(strict=True)
recipe_path = project / "resources/reader-media-recipes/windows-arm64.json"
recipe = json.loads(recipe_path.read_text(encoding="utf-8"))
manifest = json.loads((stage / "build-manifest.json").read_text(encoding="utf-8"))
if manifest != recipe:
    raise RuntimeError("media candidate recipe differs from the pinned recipe")
digest = lambda value: hashlib.sha256(value).hexdigest()
for name, expected in recipe["outputs"].items():
    if digest((stage / "ffmpeg/arm64" / (name + ".exe")).read_bytes()) != expected:
        raise RuntimeError("media executable hash mismatch")
files = []
seen = set()
for file in sorted(stage.rglob("*"), key=lambda value: value.relative_to(stage).as_posix()):
    if file.is_symlink():
        raise RuntimeError("linked media candidate payload")
    if file.is_dir():
        continue
    if not file.is_file():
        raise RuntimeError("special media candidate payload")
    name = file.relative_to(stage).as_posix()
    if name.casefold() in seen:
        raise RuntimeError("duplicate media candidate payload")
    seen.add(name.casefold())
    files.append({"path": name, "sha256": digest(file.read_bytes())})
cache = Path.home() / ".local/share/brief-dev"
directory = cache / "cache/helpers/reader-media" / recipe["outputs"]["ffmpeg"] / "win32-arm64"
directory.mkdir(parents=True, exist_ok=True)
filename = "reader-media_windows_arm64_" + digest(json.dumps(recipe, sort_keys=True, separators=(",", ":")).encode("utf-8"))[:12] + ".zip"
archive = directory / filename
handle, temporary = tempfile.mkstemp(prefix=".media-candidate-", suffix=".zip", dir=directory)
os.close(handle)
try:
    with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as target:
        for entry in files:
            name = entry["path"]
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (0o100755 if name.endswith(".exe") else 0o100644) << 16
            target.writestr(info, (stage / name).read_bytes(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    archive_hash = digest(Path(temporary).read_bytes())
    try:
        os.link(temporary, archive)
    except FileExistsError:
        if digest(archive.read_bytes()) != archive_hash:
            raise RuntimeError("refusing to replace an existing immutable media candidate")
finally:
    Path(temporary).unlink(missing_ok=True)
proof = {
    "archive": "zip",
    "archiveSha256": archive_hash,
    "cacheRelativeArchivePath": archive.relative_to(cache).as_posix(),
    "payloadFiles": sorted(files, key=lambda value: value["path"]),
    "size": archive.stat().st_size,
    "published": False,
}
print(json.dumps(proof, indent=2))
