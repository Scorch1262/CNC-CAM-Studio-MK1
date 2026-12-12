"""Baut CNC-CAM-Studio-MK1 mit PyInstaller.

    python build.py            Windows: dist/CNC-CAM-Studio-MK1.exe (eine einzelne Datei)
                               macOS:   dist/CNC-CAM-Studio-MK1.app
Wird von GitHub Actions und vom Offline-Build-Kit verwendet.
"""

import os
import shutil
import sys

import PyInstaller.__main__

ROOT = os.path.dirname(os.path.abspath(__file__))
NAME = "CNC-CAM-Studio-MK1"
SEP = os.pathsep  # ";" unter Windows, ":" sonst


def version():
    with open(os.path.join(ROOT, "VERSION"), encoding="utf-8") as f:
        return f.read().strip()


def win_version_file(ver):
    nums = [int(x) for x in (ver.split(".") + ["0", "0", "0"])[:4]]
    t = tuple(nums)
    text = f"""VSVersionInfo(
  ffi=FixedFileInfo(filevers={t}, prodvers={t}, mask=0x3f, flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([StringTable('040704b0', [
      StringStruct('CompanyName', 'Scorch1262'),
      StringStruct('FileDescription', 'CNC-CAM-Studio MK1 – Fräsvorbereitung und Simulation'),
      StringStruct('FileVersion', '{ver}'),
      StringStruct('InternalName', '{NAME}'),
      StringStruct('OriginalFilename', '{NAME}.exe'),
      StringStruct('ProductName', 'CNC-CAM-Studio MK1'),
      StringStruct('ProductVersion', '{ver}')])]),
    VarFileInfo([VarStruct('Translation', [0x0407, 1200])])
  ]
)
"""
    path = os.path.join(ROOT, "build", "version_info.txt")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return path


def main():
    ver = version()
    os.chdir(ROOT)
    shutil.rmtree(os.path.join(ROOT, "dist"), ignore_errors=True)
    data = [
        (os.path.join("cam_studio", "static"), os.path.join("cam_studio", "static")),
        (os.path.join("cam_studio", "templates"), os.path.join("cam_studio", "templates")),
        (os.path.join("cam_studio", "defaults"), os.path.join("cam_studio", "defaults")),
        ("VERSION", "cam_studio"),
    ]
    args = [
        "run.py", "--name", NAME, "--noconfirm", "--clean", "--windowed",
        "--distpath", "dist", "--workpath", os.path.join("build", "pyi"), "--specpath", "build",
        "--hidden-import", "cam_studio.server",
        "--exclude-module", "tkinter", "--exclude-module", "matplotlib", "--exclude-module", "numpy",
    ]
    for src, dst in data:
        args += ["--add-data", f"{os.path.join(ROOT, src)}{SEP}{dst}"]
    if sys.platform == "win32":
        args += ["--onefile", "--icon", os.path.join(ROOT, "assets", "icon.ico"), "--version-file", win_version_file(ver)]
    elif sys.platform == "darwin":
        args += ["--onedir", "--icon", os.path.join(ROOT, "assets", "icon.png"),
                 "--osx-bundle-identifier", "de.scorch1262.cnc-cam-studio-mk1"]
    else:
        args += ["--onefile"]
    print(f"Baue {NAME} v{ver} …")
    PyInstaller.__main__.run(args)
    print(f"Fertig: {os.path.join(ROOT, 'dist')}")


if __name__ == "__main__":
    main()
