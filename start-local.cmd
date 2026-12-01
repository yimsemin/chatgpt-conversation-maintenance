@echo off
rem 대화 정리 앱을 켠다. 이 창이 앱이다: 창을 닫거나 Ctrl+C 를 누르면 앱이 종료된다.
setlocal
title ChatGPT Conversation Maintenance - Closing this window stops the app
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 24 or later was not found. Install Node.js and try again.
  pause
  exit /b 1
)
node "%~dp0src\launcher.js"
set "STATUS=%ERRORLEVEL%"
echo.
if "%STATUS%"=="0" (
  echo The app has stopped. You can close this window.
) else (
  echo The app failed to start or stopped unexpectedly. See the message above.
)
pause
exit /b %STATUS%
