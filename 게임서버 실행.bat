@echo off
chcp 65001 >nul
title 산타 선물 대작전 - 원클릭 게임 서버 + Cloudflare
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [오류] Node.js가 설치되어 있지 않습니다. https://nodejs.org 에서 설치해 주세요.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [초기 설정] 필요한 패키지를 설치하는 중...
    call npm install
)

node "%~dp0start-cloudflare.js"
echo.
pause
