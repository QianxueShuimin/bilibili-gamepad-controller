@echo off
setlocal
set "ROOT=%~dp0"
set "SRC=%ROOT%dist\bilibili-gamepad-controller-v1.0.0"
set "DEST=%USERPROFILE%\BiliGamepadController\extension"

if not exist "%SRC%\manifest.json" (
  echo [ERROR] dist folder not found.
  echo Run: powershell -ExecutionPolicy Bypass -File tools\package.ps1
  pause
  exit /b 1
)

if exist "%DEST%" rmdir /s /q "%DEST%"
mkdir "%DEST%" 2>nul
xcopy /E /I /Y "%SRC%\*" "%DEST%\" >nul

echo.
echo Extension copied to:
echo   %DEST%
echo.
echo Next steps:
echo   1) edge://extensions/  -^> enable "Developer mode"
echo   2) click "Load unpacked"
echo   3) select the folder above
echo.
start "" msedge.exe "edge://extensions/"
pause
