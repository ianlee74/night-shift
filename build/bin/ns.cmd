@echo off
rem `ns`: runs Night Shift's CLI with the app's own runtime (Electron in Node mode).
setlocal
set "NIGHT_SHIFT_EXE=%~dp0..\..\Night Shift.exe"
set "ELECTRON_RUN_AS_NODE=1"
"%NIGHT_SHIFT_EXE%" "%~dp0..\app.asar\out\main\cli.js" %*
exit /b %ERRORLEVEL%
