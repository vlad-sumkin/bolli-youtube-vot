#!/usr/bin/env python3
"""Package apps/bolli-youtube into a verified webOS IPK."""

from __future__ import annotations

import argparse
import io
import json
import os
from pathlib import Path
import shutil
import stat
import tarfile
import time

AR_MAGIC = b"!<arch>\n"
AR_HEADER_SIZE = 60
EXPECTED_MEMBERS = ("debian-binary", "control.tar.gz", "data.tar.gz")
EXPECTED_UID = 0
EXPECTED_GID = 5000
EXPECTED_DIRECTORY_MODE = 0o775


def make_tar_dir(arcname: str, mtime: int) -> tarfile.TarInfo:
    info = tarfile.TarInfo(arcname)
    info.type = tarfile.DIRTYPE
    info.mode = 0o775
    info.uid = 0
    info.gid = 5000
    info.mtime = mtime
    return info


def add_bytes_file(tf: tarfile.TarFile, arcname: str, data: bytes, mode: int, mtime: int) -> int:
    info = tarfile.TarInfo(arcname)
    info.mode = mode
    info.uid = 0
    info.gid = 5000
    info.mtime = mtime
    info.size = len(data)
    tf.addfile(info, io.BytesIO(data))
    return len(data)


def ensure_parent_dirs(tf: tarfile.TarFile, seen_dirs: set[str], rel_dir: str, mtime: int) -> None:
    parts = [p for p in rel_dir.split("/") if p]
    acc = "."
    for part in parts:
        acc = f"{acc}/{part}"
        arc = acc + "/"
        if arc not in seen_dirs:
            seen_dirs.add(arc)
            tf.addfile(make_tar_dir(arc, mtime))


def add_tree(tf: tarfile.TarFile, seen_dirs: set[str], src_dir: Path, dest_rel: str, mtime: int) -> int:
    total = 0
    ensure_parent_dirs(tf, seen_dirs, dest_rel, mtime)
    for root, dirs, files in os.walk(src_dir):
        dirs.sort()
        files.sort()
        rel_sub = Path(root).relative_to(src_dir)
        cur_rel = dest_rel if str(rel_sub) == "." else f"{dest_rel}/{rel_sub.as_posix()}"
        ensure_parent_dirs(tf, seen_dirs, cur_rel, mtime)
        for name in files:
            fp = Path(root) / name
            data = fp.read_bytes()
            is_exec = bool(stat.S_IMODE(fp.stat().st_mode) & 0o111)
            mode = 0o755 if is_exec else 0o644
            total += add_bytes_file(tf, f"./{cur_rel}/{name}", data, mode, mtime)
    return total


def build_control_tar(app_id: str, version: str, installed_size: int, mtime: int) -> bytes:
    control_txt = (
        f"Package: {app_id}\n"
        f"Version: {version}\n"
        "Section: misc\n"
        "Priority: optional\n"
        "Architecture: all\n"
        f"Installed-Size: {installed_size}\n"
        "Maintainer: aktiwers + VOT\n"
        "Description: Bolli YouTube with Yandex VOT\n"
        "webOS-Package-Format-Version: 2\n"
        "webOS-Packager-Version: 1.0.0\n"
    ).encode("utf-8")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        add_bytes_file(tf, "./control", control_txt, 0o644, mtime)
    return buf.getvalue()


def make_ar_member(name: str, data: bytes, mtime: int) -> bytes:
    header = f"{name:<16}{mtime:<12}{0:<6}{0:<6}{100644:<8}{len(data):<10}`\n".encode("ascii")
    if len(header) != 60:
        raise RuntimeError(f"Bad ar header length: {len(header)}")
    return header + data + (b"\n" if len(data) % 2 else b"")


def _parse_decimal(field: bytes, label: str) -> int:
    try:
        return int(field.decode("ascii").strip())
    except ValueError as error:
        raise ValueError(f"Invalid {label} field: {field!r}") from error


def verify_ipk_container(package: Path) -> None:
    """Verify webOS IPK container magic, ar member order, gzip tarballs, ownership, and dir modes."""
    contents = package.read_bytes()
    if not contents.startswith(AR_MAGIC):
        raise ValueError("Missing ar archive magic")
    offset = len(AR_MAGIC)
    members: dict[str, tuple[int, bytes]] = {}
    order: list[str] = []
    while offset < len(contents):
        header = contents[offset : offset + AR_HEADER_SIZE]
        if len(header) != AR_HEADER_SIZE or header[58:60] != b"`\n":
            raise ValueError(f"Invalid ar member header at byte {offset}")
        raw_name = header[0:16].decode("ascii").rstrip()
        if raw_name.endswith("/"):
            raise ValueError(f"GNU ar member name is not webOS-compatible: {raw_name}")
        mtime = _parse_decimal(header[16:28], "mtime")
        size = _parse_decimal(header[48:58], "size")
        if mtime <= 0:
            raise ValueError(f"IPK member {raw_name} has invalid mtime")
        data_start = offset + AR_HEADER_SIZE
        data_end = data_start + size
        if data_end > len(contents):
            raise ValueError(f"IPK member {raw_name} extends beyond archive")
        order.append(raw_name)
        members[raw_name] = (mtime, contents[data_start:data_end])
        offset = data_end + (size % 2)
    if tuple(order) != EXPECTED_MEMBERS:
        raise ValueError(f"Unexpected IPK members: {order}; expected {list(EXPECTED_MEMBERS)}")
    if members["debian-binary"][1] != b"2.0\n":
        raise ValueError("debian-binary does not contain 2.0")
    for tar_name in ("control.tar.gz", "data.tar.gz"):
        with tarfile.open(fileobj=io.BytesIO(members[tar_name][1]), mode="r:gz") as arc:
            arc_members = arc.getmembers()
            if tar_name == "data.tar.gz":
                for m in arc_members:
                    if m.uid != EXPECTED_UID or m.gid != EXPECTED_GID:
                        raise ValueError(f"Unexpected ownership for {m.name}: {m.uid}:{m.gid}")
                    if m.isdir() and m.mode != EXPECTED_DIRECTORY_MODE:
                        raise ValueError(f"Unexpected directory mode for {m.name}: {m.mode:04o}")
    print(f"Valid webOS IPK container: {package}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Package apps/bolli-youtube into a verified webOS IPK.")
    parser.add_argument("--copy-to", type=Path, default=None, help="Optional directory to also copy the built IPK into.")
    args = parser.parse_args()

    repo = Path(__file__).resolve().parents[1]
    app_dir = repo / "apps" / "bolli-youtube"
    appinfo = json.loads((app_dir / "appinfo.json").read_text(encoding="utf-8"))
    app_id = appinfo["id"]
    version = appinfo["version"]
    ipk_name = f"{app_id}_{version}_all.ipk"

    out_dir = repo / "output"
    out_dir.mkdir(parents=True, exist_ok=True)
    ipk_path = out_dir / ipk_name

    mtime = int(time.time())
    app_rel = f"usr/palm/applications/{app_id}"
    service_id = f"{app_id}.vot"
    svc_dir = repo / "services" / service_id
    if not svc_dir.is_dir():
        raise RuntimeError(f"Missing service directory: {svc_dir}")
    pkg_info_bytes = (json.dumps({
        "id": app_id,
        "version": version,
        "app": app_id,
        "services": [service_id],
    }, indent=2) + "\n").encode("utf-8")
    pkg_rel = f"usr/palm/packages/{app_id}"
    svc_rel = f"usr/palm/services/{service_id}"

    data_buf = io.BytesIO()
    seen_dirs: set[str] = set()
    with tarfile.open(fileobj=data_buf, mode="w:gz", format=tarfile.USTAR_FORMAT) as tf:
        total_bytes = add_tree(tf, seen_dirs, app_dir, app_rel, mtime)
        ensure_parent_dirs(tf, seen_dirs, pkg_rel, mtime)
        total_bytes += add_bytes_file(tf, f"./{pkg_rel}/packageinfo.json", pkg_info_bytes, 0o644, mtime)
        total_bytes += add_tree(tf, seen_dirs, svc_dir, svc_rel, mtime)

    control_gz = build_control_tar(app_id, version, total_bytes, mtime)
    data_gz = data_buf.getvalue()

    ar_bytes = bytearray(b"!<arch>\n")
    ar_bytes += make_ar_member("debian-binary", b"2.0\n", mtime)
    ar_bytes += make_ar_member("control.tar.gz", control_gz, mtime)
    ar_bytes += make_ar_member("data.tar.gz", data_gz, mtime)

    ipk_path.write_bytes(bytes(ar_bytes))
    print(f"Built IPK: {ipk_path} ({ipk_path.stat().st_size} bytes)")

    copy_dir = args.copy_to if args.copy_to is not None else (Path.home() / "Downloads")
    if copy_dir.is_dir():
        dl_path = copy_dir / ipk_name
        shutil.copy2(ipk_path, dl_path)
        print(f"Copied to: {dl_path}")
    elif args.copy_to is not None:
        args.copy_to.mkdir(parents=True, exist_ok=True)
        dl_path = args.copy_to / ipk_name
        shutil.copy2(ipk_path, dl_path)
        print(f"Copied to: {dl_path}")

    verify_ipk_container(ipk_path)


if __name__ == "__main__":
    main()
