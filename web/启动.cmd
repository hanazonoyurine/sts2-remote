@echo off
chcp 65001 >nul
cd /d "%~dp0"
title STS2 Remote

set "NODE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%LOCALAPPDATA%\Programs\Tuanjie Cowork\cli\bin\win32-x64\node.exe" (
    set "NODE=%LOCALAPPDATA%\Programs\Tuanjie Cowork\cli\bin\win32-x64\node.exe"
  ) else (
    echo [ERROR] node.exe not found. Please install Node.js first.
    pause
    exit /b 1
  )
)

"%NODE%" server.mjs

echo.
echo Server stopped. Close this window or press any key.
pause >nul
