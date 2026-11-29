@echo off
rem Starts StencilDesigner3 with Python. Extra arguments are passed to serve.py.
cd /d "%~dp0"

py -3 --version >nul 2>&1
if not errorlevel 1 (
    py -3 serve.py %*
    goto :end
)

rem The Microsoft Store "python" alias fails this check, so it is treated as not installed.
python --version >nul 2>&1
if not errorlevel 1 (
    python serve.py %*
    goto :end
)

echo Python 3 was not found.
echo Install it from https://www.python.org/downloads/windows/
echo and enable "Add python.exe to PATH" in the installer.

:end
echo.
pause
