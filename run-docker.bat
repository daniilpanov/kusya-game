@echo off
REM Docker launcher for Windows: runs run-docker.sh --up in the default WSL distro.
REM Requires docker compose in that distro.
setlocal
cd /d "%~dp0"

if not defined KUSYA_PORT if exist .env (
    for /f "usebackq tokens=1,* delims==" %%a in (".env") do (
        if "%%a"=="KUSYA_PORT" set "KUSYA_PORT=%%~b"
        if /i "%%a"=="export KUSYA_PORT" set "KUSYA_PORT=%%~b"
    )
)
if not defined KUSYA_PORT set "KUSYA_PORT=8080"

for /f "usebackq delims=" %%i in (`wsl wslpath -a "%~dp0"`) do set "WSL_PATH=%%i"
if not defined WSL_PATH goto :no_wsl

wsl -e bash "%WSL_PATH%/run-docker.sh" --up
set "EXITCODE=%ERRORLEVEL%"
if not "%EXITCODE%"=="0" goto :failed

start "" "http://localhost:%KUSYA_PORT%"
exit /b 0

:no_wsl
echo ERROR: could not resolve this folder inside WSL (wslpath failed).
echo Install WSL (wsl --install) and make sure your default distro has docker compose available.
pause
exit /b 1

:failed
echo.
echo Docker launcher failed with exit code %EXITCODE%. See messages above.
echo Hint: on a C:\ (NTFS) checkout the share may ignore unix permissions; moving the project into the WSL filesystem (e.g. \\wsl.localhost\Ubuntu\home\you\kusya-game) makes the permission fix reliable.
pause
exit /b %EXITCODE%
