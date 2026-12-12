@echo off
rem CNC-CAM-Studio-MK1 - Offline-Build-Kit, Schritt 1 (braucht Internet, nur einmal noetig)
rem Laedt alle Python-Pakete fuer den Bau in den Ordner "wheels".
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul || (echo Python wurde nicht gefunden. Bitte Python 3.12 64-bit installieren. & pause & exit /b 1)
python --version
python -m pip download -r ..\requirements-build.txt -d wheels || (echo Herunterladen fehlgeschlagen. & pause & exit /b 1)
echo.
echo Fertig. Der Ordner "wheels" kann jetzt mit dem Kit auf einen Rechner ohne Internet kopiert werden.
pause
