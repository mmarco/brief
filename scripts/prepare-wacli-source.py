#!/usr/bin/env python3
"""Stage the corresponding source for the wacli binary pinned by Brief."""

import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
from urllib.parse import quote
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ("darwin-arm64", "win32-arm64")


def read_json(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


def prepare_windows_source(source, pin):
    recipe = read_json(pin["sourceBuild"])
    if recipe["sourceCommit"] != pin["sourceCommit"] or recipe["patch"]["sha256"] != pin["patchSha256"]:
        raise ValueError("The Windows source recipe differs from the binary pin")
    subprocess.run(
        [
            "node", "-e",
            """const { verifySourceTree, verifyPatch } = require('./scripts/windows/helper-source.cjs');
            const recipe = require('./' + process.argv[1]);
            const original = require('./' + recipe.sourceManifest);
            verifySourceTree(process.argv[2], original);
            verifyPatch(recipe.patch.path, recipe.patch.sha256);
            const { execFileSync } = require('node:child_process');
            execFileSync('git', ['-c', 'core.autocrlf=false', '-C', process.argv[2],
              'apply', '--no-index', '--whitespace=error-all', require('node:path').resolve(recipe.patch.path)]);
            const files = new Map(original.files.map((file) => [file.path, file]));
            for (const file of recipe.patchedFiles) files.set(file.path, file);
            verifySourceTree(process.argv[2], { files: [...files.values()] });""",
            pin["sourceBuild"], str(source),
        ],
        cwd=ROOT,
        check=True,
    )
    toolchain = read_json(recipe["toolchainLock"])
    (source / "brief-windows-toolchain.json").write_text(
        json.dumps(toolchain, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return f"""Use Go {toolchain["go"]["version"]} and the ARM64 UCRT LLVM/MinGW
compiler in `brief-windows-toolchain.json`. Set `CC` and `CXX` to the
`aarch64-w64-mingw32` Clang and Clang++ executables.

```powershell
$env:GOOS = "windows"
$env:GOARCH = "arm64"
$env:GOARM64 = "v8.0"
$env:CGO_ENABLED = "1"
$env:CGO_CFLAGS = "-Wno-error=missing-braces"
go build -mod=vendor -trimpath -buildvcs=false -tags sqlite_fts5 -ldflags '{recipe["ldflags"]}' -o wacli.exe {recipe["module"]}
```

The files in this archive already include Brief's Windows patch
`{pin["patchSha256"]}`.
"""


def write_archive(source, archive, commit):
    # Serialize portable, stable tar headers and omit host-specific metadata.
    with archive.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as tar:
            for file in sorted(source.rglob("*")):
                entry = tar.gettarinfo(str(file), arcname=f"wacli-{commit}/{file.relative_to(source).as_posix()}")
                entry.uid = entry.gid = entry.mtime = 0
                entry.uname = entry.gname = ""
                if entry.isdir():
                    entry.mode = 0o755
                    tar.addfile(entry)
                elif entry.isfile():
                    entry.mode = 0o755 if entry.mode & 0o111 else 0o644
                    with file.open("rb") as content:
                        tar.addfile(entry, content)
                else:
                    raise ValueError(f"Unexpected source input {file.relative_to(source)}")


def fetch_source_input(pin, work):
    release = pin["githubRelease"]
    source_input = pin["sourceInput"]
    upstream = work / "fork.tar.gz"
    asset = quote(source_input["asset"], safe="")
    tag = quote(release["tag"], safe="")
    url = f"https://github.com/{release['repo']}/releases/download/{tag}/{asset}"
    with urlopen(url, timeout=120) as response, upstream.open("wb") as output:
        shutil.copyfileobj(response, output)
    with upstream.open("rb") as downloaded:
        if hashlib.file_digest(downloaded, "sha256").hexdigest() != source_input["sha256"]:
            raise ValueError("The downloaded wacli source input does not match its pin")
    with tarfile.open(upstream) as tar:
        if tar.pax_headers.get("comment") != pin["sourceCommit"]:
            raise ValueError("The GitHub archive does not identify the pinned source revision")
        tar.extractall(work, filter="data")
    return work / source_input["root"]


def prepare(target, candidate):
    lock = read_json("wacli.lock.json")
    pin = lock if target == "darwin-arm64" else lock["artifacts"][target]
    commit = pin["sourceCommit"]
    destination = ROOT / "release" / "wacli-sources" / target
    destination.mkdir(parents=True, exist_ok=True)
    # Git must apply the Windows patch outside Brief's checkout.
    with tempfile.TemporaryDirectory(prefix="brief-wacli-source-") as temporary:
        work = Path(temporary)
        source = fetch_source_input(pin, work)
        if target == "win32-arm64":
            instructions = prepare_windows_source(source, pin)
        else:
            version = pin["buildVersion"]
            instructions = f"""Use the Go toolchain in `go.mod` and the Xcode command-line tools.

```sh
CGO_ENABLED=1 GOOS=darwin GOARCH=arm64 go build -mod=vendor -trimpath -tags sqlite_fts5 \\
  -ldflags '-s -w -X main.version={version} -X main.releaseLinkerSetting=wacli-release-linker-version=[{version}]' \\
  -o wacli ./cmd/wacli
```

For a universal helper, build the `amd64` slice too and combine the slices with
`lipo -create -output wacli`. The release adds its own code signature and
build revision metadata.
"""
        go_env = dict(os.environ, GOENV="off", GOFLAGS="", GOWORK="off", GOTOOLCHAIN="local", GOTELEMETRY="off")
        subprocess.run(["go", "mod", "vendor"], cwd=source, env=go_env, check=True)
        libsignal_license = source / "vendor" / "go.mau.fi" / "libsignal" / "LICENSE"
        if not libsignal_license.is_file():
            raise ValueError("The vendored libsignal license is missing")
        shutil.copyfile(ROOT / "resources/wacli-notices/GPL-3.0.txt", source / "GPL-3.0.txt")
        (source / "DIRECT-DOWNLOAD.md").write_text(
            f"""# wacli corresponding source for {target}

This source archive matches the helper pinned by Brief for {target}.
The source revision is `{commit}`. The source archive includes the pinned Go
dependencies in `vendor`, with their license notices.

The linked wacli executable is distributed under GNU GPL version 3.
See `GPL-3.0.txt`, `LICENSE`, and the notices in `vendor`.

## Build

{instructions}""",
            encoding="utf-8",
            newline="\n",
        )
        archive = work / "wacli-source.tar.gz"
        write_archive(source, archive, commit)
        with archive.open("rb") as packaged:
            checksum = hashlib.file_digest(packaged, "sha256").hexdigest()
        if checksum != pin.get("sourceArchiveSha256") and not candidate:
            raise ValueError(f"The {target} source archive does not match its pin. Built SHA-256 {checksum}")
        with tempfile.TemporaryDirectory(prefix=".publish-", dir=destination) as staged:
            staged_archive = Path(staged) / archive.name
            shutil.copyfile(archive, staged_archive)
            staged_archive.replace(destination / archive.name)
        print(f"{target} {checksum} {destination / archive.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--candidate", action="store_true", help="stage and print the checksum before a new pin is set")
    args = parser.parse_args()
    prepare(args.target, args.candidate)
