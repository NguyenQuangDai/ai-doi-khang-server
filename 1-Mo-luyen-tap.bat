@echo off
rem Bat bo luyen tap AI Doi Khang va mo trinh duyet. Dong cua so nay de tat.
chcp 65001 >nul
cd /d "%~dp0"
title AI Doi Khang - Luyen tap
"%~dp0runtime\node.exe" "%~dp0app\server.js" --open %*
echo.
pause
