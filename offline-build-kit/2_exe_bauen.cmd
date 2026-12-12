@echo off
rem CNC-CAM-Studio-MK1 - Offline-Build-Kit, Schritt 2 (ohne Internet)
rem Baut dist\CNC-CAM-Studio-MK1.exe aus den Paketen im Ordner "wheels".
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (echo Python wurde nicht gefunden. Bitte Python 3.12 64-bit installieren. & pause & exit /b 1)
if not exist wheels\ (echo Ordner "wheels" fehlt - zuerst 1_pakete_herunterladen.cmd ausfuehren. & pause & exit /b 1)
cd ..
if not exist .venv-build\Scripts\python.exe (
  echo Erzeuge Bauumgebung .venv-build ...
  python -m venv .venv-build || (echo venv konnte nicht erstellt werden. & pause & exit /b 1)
)
.venv-build\Scripts\python.exe -m pip install --no-index --find-links offline-build-kit\wheels -r requirements-build.txt || (echo Installation der Pakete fehlgeschlagen - passt die Python-Version zu den Paketen? & pause & exit /b 1)
.venv-build\Scripts\python.exe build.py || (echo Bau fehlgeschlagen. & pause & exit /b 1)
echo.
echo Fertig: %cd%\dist\CNC-CAM-Studio-MK1.exe
explorer dist
pause
