# Offline-Build-Kit

Damit lässt sich die Windows-exe auch auf einem Rechner **ohne Internet** bauen.

## Fertiges Kit von GitHub (empfohlen)

Bei jedem Release liegt `CNC-CAM-Studio-MK1-Offline-Build-Kit-vX.Y.Z.zip` bei. Darin ist der komplette
Quellcode **und** der Ordner `offline-build-kit/wheels` mit allen Paketen (Flask, pywebview, PyInstaller …).

1. Auf dem Offline-Rechner **Python 3.12 (64-bit)** installieren (Installer vorher herunterladen,
   Haken bei „Add python.exe to PATH“ setzen). Die Pakete im Kit sind für Python 3.12 gebaut.
2. ZIP entpacken, `offline-build-kit\2_exe_bauen.cmd` doppelklicken.
3. Ergebnis: `dist\CNC-CAM-Studio-MK1.exe`

## Kit selbst füllen

Auf einem Rechner **mit** Internet und derselben Python-Version wie später offline:

1. `offline-build-kit\1_pakete_herunterladen.cmd` ausführen → Ordner `wheels` entsteht.
2. Den ganzen Repo-Ordner (inkl. `wheels`) auf den Offline-Rechner kopieren.
3. Dort `offline-build-kit\2_exe_bauen.cmd` ausführen.

## Mac

`offline-build-kit/mac_bauen.sh` baut `dist/CNC-CAM-Studio-MK1.app`. Für einen Offline-Bau vorher auf einem Mac mit
Internet `python3 -m pip download -r requirements-build.txt -d offline-build-kit/wheels-mac` ausführen.

## Hinweise

- Die Bauumgebung landet in `.venv-build` im Repo-Ordner (steht in `.gitignore`).
- Zum Starten der exe braucht Windows die **Microsoft Edge WebView2 Runtime** – bei Windows 10/11 ist sie
  normalerweise schon installiert. Offline-Installer: „WebView2 Runtime – Evergreen Standalone Installer“ von Microsoft.
