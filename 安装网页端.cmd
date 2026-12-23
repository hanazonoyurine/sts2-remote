@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 安装 / 更新 STS2 网页端
powershell -NoProfile -ExecutionPolicy Bypass -File "scripts\install-web.ps1"
echo.
pause