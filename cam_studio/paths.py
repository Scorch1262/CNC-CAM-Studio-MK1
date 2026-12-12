"""Pfade für Programmdateien (auch in der gepackten exe) und den Datenordner."""

import os
import sys

APP_NAME = "CNC-CAM-Studio-MK1"
FROZEN = getattr(sys, "frozen", False)

# Programmdateien (static/, templates/, defaults/)
if FROZEN:
    PKG = os.path.join(getattr(sys, "_MEIPASS", os.path.dirname(sys.executable)), "cam_studio")
else:
    PKG = os.path.dirname(os.path.abspath(__file__))

BASE = os.path.dirname(PKG) if not FROZEN else os.path.dirname(os.path.abspath(sys.executable))


def _writable(path):
    try:
        os.makedirs(path, exist_ok=True)
        test = os.path.join(path, ".schreibtest")
        with open(test, "w", encoding="utf-8") as f:
            f.write("ok")
        os.remove(test)
        return True
    except OSError:
        return False


def _user_dir():
    if sys.platform == "win32":
        root = os.environ.get("APPDATA") or os.path.expanduser("~")
    elif sys.platform == "darwin":
        root = os.path.expanduser("~/Library/Application Support")
    else:
        root = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    return os.path.join(root, APP_NAME)


def data_dir():
    """Eigene Profile + Einstellungen.

    Reihenfolge: Umgebungsvariable CAM_STUDIO_DATA → Ordner „daten“ neben der exe
    (portable, wenn beschreibbar; nicht in einer Mac-App) → Benutzerordner.
    """
    env = os.environ.get("CAM_STUDIO_DATA")
    if env:
        os.makedirs(env, exist_ok=True)
        return env
    in_app_bundle = sys.platform == "darwin" and ".app/Contents" in BASE
    portable = os.path.join(BASE, "daten")
    if not in_app_bundle and _writable(portable):
        return portable
    d = _user_dir()
    os.makedirs(d, exist_ok=True)
    return d


def version():
    for p in (os.path.join(PKG, "VERSION"), os.path.join(BASE, "VERSION")):
        try:
            with open(p, encoding="utf-8") as f:
                return f.read().strip()
        except OSError:
            continue
    return "0.0.0"
