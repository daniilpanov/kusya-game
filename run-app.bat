@echo off
REM Local launcher: starts the PHP built-in server in the foreground.
setlocal
cd /d "%~dp0"
if not defined PORT set "PORT=18080"
if not defined KUSYA_ASSISTANT_STATE set "KUSYA_ASSISTANT_STATE=%CD%\db\assistant-state"
where php >nul 2>&1
if errorlevel 1 goto :no_php
echo Kusya Novell: http://localhost:%PORT% (Ctrl+C to stop)
php -d upload_max_filesize=32M -d post_max_size=32M -S 0.0.0.0:%PORT% router.php
set "EXITCODE=%ERRORLEVEL%"
if not "%EXITCODE%"=="0" goto :failed
exit /b 0

:no_php
echo ERROR: 'php' not found in PATH (install PHP 8.2 for Windows, or use run-docker.bat for the Docker stack).
pause
exit /b 1

:failed
echo.
echo App launcher failed with exit code %EXITCODE%. See messages above.
pause
exit /b %EXITCODE%
