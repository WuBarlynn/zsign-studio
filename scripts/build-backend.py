#!/usr/bin/env python3
"""Build a standalone pymobiledevice3 backend for the current platform.

The resulting folder is copied to resources/bin/<platform>-<arch>/pymobiledevice3
so the Tauri bundle can include it as a resource.
"""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
import venv
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / ".build"
VENV = BUILD / "pmd-venv"
ENTRY = BUILD / "pmd_entry.py"
DIST = BUILD / "pmd-dist"
WORK = BUILD / "pmd-work"
SPEC = BUILD / "pmd-spec"
CACHE = BUILD / "pyi-cache"
PMD_VERSION = os.environ.get("PMD_VERSION", "11.65.0")
PYINSTALLER_VERSION = os.environ.get("PYINSTALLER_VERSION", "6.22.3")


def platform_key() -> str:
    if sys.platform == "darwin":
        name = "darwin"
    elif sys.platform.startswith("linux"):
        name = "linux"
    elif sys.platform == "win32":
        name = "win32"
    else:
        name = sys.platform

    machine = platform.machine().lower()
    if machine in {"arm64", "aarch64"}:
        arch = "arm64"
    elif machine in {"x86_64", "amd64"}:
        arch = "x64"
    else:
        arch = machine or "x64"
    return f"{name}-{arch}"


def run(command: list[str], **kwargs) -> None:
    print("+", " ".join(command), flush=True)
    subprocess.check_call(command, cwd=ROOT, **kwargs)


def main() -> int:
    key = platform_key()
    BUILD.mkdir(parents=True, exist_ok=True)
    for folder in (DIST, WORK, SPEC, CACHE):
        folder.mkdir(parents=True, exist_ok=True)

    if not (VENV / "pyvenv.cfg").exists():
        print(f"creating venv at {VENV}")
        venv.EnvBuilder(with_pip=True, clear=True).create(VENV)

    python = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    run([str(python), "-m", "pip", "install", "--upgrade", "pip"])
    run([str(python), "-m", "pip", "install", f"pymobiledevice3=={PMD_VERSION}", f"pyinstaller=={PYINSTALLER_VERSION}"])

    ENTRY.write_text(
        "import sys\n"
        "from pymobiledevice3.__main__ import main\n"
        "if __name__ == '__main__':\n"
        "    sys.exit(main())\n",
        encoding="utf-8",
    )

    env = {**os.environ, "PYINSTALLER_CONFIG_DIR": str(CACHE)}
    distribution_names = subprocess.check_output(
        [
            str(python),
            "-c",
            "import importlib.metadata as m; print(*sorted({d.metadata['Name'] for d in m.distributions() if d.metadata['Name']}), sep=chr(10))",
        ],
        text=True,
    ).splitlines()

    pyinstaller_args = [
        str(python),
        "-m",
        "PyInstaller",
        "--onedir",
        "--name",
        "pymobiledevice3",
        "--clean",
        "--noconfirm",
        "--collect-submodules",
        "pymobiledevice3",
        "--collect-data",
        "pymobiledevice3",
        "--collect-submodules",
        "apple_compress",
        # pytun_pmd3 loads wintun.dll through ctypes at runtime, so PyInstaller's
        # import analysis never sees it. Without --collect-all the Windows bundle
        # crashes on every lockdown call with PyInstallerImportError.
        "--collect-all",
        "pytun_pmd3",
        "--distpath",
        str(DIST),
        "--workpath",
        str(WORK),
        "--specpath",
        str(SPEC),
    ]
    for name in distribution_names:
        pyinstaller_args.extend(["--copy-metadata", name])
    pyinstaller_args.append(str(ENTRY))
    run(pyinstaller_args, env=env)

    source = DIST / "pymobiledevice3"
    if not source.exists():
        raise SystemExit(f"PyInstaller output missing: {source}")

    destination = ROOT / "resources" / "bin" / key / "pymobiledevice3"
    if destination.exists():
        shutil.rmtree(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, destination)

    wintun = destination / "_internal" / "pytun_pmd3" / "wintun" / "bin" / "amd64" / "wintun.dll"
    if not wintun.exists():
        raise SystemExit(f"backend is missing {wintun}; pytun_pmd3 data was not collected")

    executable = destination / ("pymobiledevice3.exe" if os.name == "nt" else "pymobiledevice3")
    if os.name != "nt":
        executable.chmod(0o755)

    print(f"\nbackend ready: {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
