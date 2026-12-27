@echo off
rem Double-click this file to open Declutter.
cd /d "%~dp0"
where npm >nul 2>nul
if errorlevel 1 (
  echo Declutter needs Node.js. Please install it from nodejs.org, then try again.
  pause
  exit /b 1
)
if not exist "node_modules\electron\package.json" (
  echo Setting up Declutter for the first time. This can take a few minutes...
  call npm ci
  if errorlevel 1 (
    echo Setup did not finish. Check your internet connection and try again.
    pause
    exit /b 1
  )
)
call npm start
if errorlevel 1 pause
