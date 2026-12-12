#!/bin/bash
# CNC-CAM-Studio-MK1 – Mac-App bauen (mit Ordner „wheels“ auch ohne Internet)
set -e
cd "$(dirname "$0")/.."
PY=${PYTHON:-python3}
[ -x .venv-build/bin/python ] || "$PY" -m venv .venv-build
if [ -d offline-build-kit/wheels-mac ]; then
  .venv-build/bin/python -m pip install --no-index --find-links offline-build-kit/wheels-mac -r requirements-build.txt
else
  .venv-build/bin/python -m pip install -r requirements-build.txt
fi
.venv-build/bin/python build.py
echo "Fertig: $(pwd)/dist/CNC-CAM-Studio-MK1.app"
