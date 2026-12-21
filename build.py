#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Build a reproducible Thunderbird XPI and, optionally, a source archive."""

import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
ADDON = ROOT / "addon"
RELEASE_FILES = ("README.md", "LICENSE", "DATENSCHUTZ.md", "ATN_Review_Notes.md", "build.py", ".gitignore")


def write_archive(output, files):
    with ZipFile(output, "x", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in sorted(files.items()):
            info = ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes(), compresslevel=9)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "dist")
    parser.add_argument("--source", action="store_true", help="also create a source ZIP")
    settings = parser.parse_args()
    settings.out.mkdir(parents=True, exist_ok=True)
    version = json.loads((ADDON / "manifest.json").read_text(encoding="utf-8"))["version"]
    label = f"Schreibunterstuetzung_mit_ChatGPT_{version}"
    files = {path.relative_to(ADDON).as_posix(): path for path in ADDON.iterdir() if path.is_file() and not path.name.startswith(".")}
    files["LICENSE"] = ROOT / "LICENSE"
    release = settings.out / f"{label}.xpi"
    write_archive(release, files)
    print(release)
    if settings.source:
        source_files = {f"addon/{name}": path for name, path in files.items() if name != "LICENSE"}
        source_files.update({name: ROOT / name for name in RELEASE_FILES})
        source_files.update(
            {path.relative_to(ROOT).as_posix(): path for path in (ROOT / "tests").iterdir()
             if path.suffix in {".js", ".html", ".py", ".md"} and not path.name.startswith(".")}
        )
        source_files.update(
            {path.relative_to(ROOT).as_posix(): path for path in (ROOT / "gateway").iterdir()
             if path.suffix in {".md", ".py"}}
        )
        source = settings.out / f"{label}_Quellcode.zip"
        write_archive(source, source_files)
        print(source)


if __name__ == "__main__":
    main()
