@echo off
rem Chay bot JavaScript cua ban voi tran luyen tap.
rem   Bam dup: chay bots\bot.js voi PLAYER_ID=me
rem   Keo tha mot file .js vao file nay: chay file do
rem   Dong lenh: 2-Chay-bot-JS.bat bots\bot2.js me2   (bot thu hai; me3, me4 cho bot thu ba, thu tu)
chcp 65001 >nul
cd /d "%~dp0"
title AI Doi Khang - Bot JavaScript

set "API_URL=http://127.0.0.1:4100/api"
set "GAME_ID=local"
set "PLAYER_ID=me"
set "PLAYER_TOKEN=local"
if /i "%~2"=="me2" set "PLAYER_ID=me2" & set "PLAYER_TOKEN=local2"
if /i "%~2"=="me3" set "PLAYER_ID=me3" & set "PLAYER_TOKEN=local3"
if /i "%~2"=="me4" set "PLAYER_ID=me4" & set "PLAYER_TOKEN=local4"

set "BOT=%~1"
if "%BOT%"=="" set "BOT=bots\bot.js"
if not exist "%BOT%" (
  echo Khong tim thay file bot: %BOT%
  pause
  exit /b 1
)

echo Chay %BOT% voi PLAYER_ID=%PLAYER_ID%. Dong cua so nay de dung bot.
echo.
"%~dp0runtime\node.exe" "%BOT%"
echo.
echo Bot da dung.
pause
