@echo off
rem Chay bot Python cua ban voi tran luyen tap. Dung Python 3.12 di kem (runtime\python), khong can cai.
rem   Bam dup: chay bots\bot.py voi PLAYER_ID=me
rem   Keo tha mot file .py vao file nay: chay file do
rem   Dong lenh: 3-Chay-bot-Python.bat bots\bot2.py me2   (bot thu hai; me3, me4 cho bot thu ba, thu tu)
chcp 65001 >nul
cd /d "%~dp0"
title AI Doi Khang - Bot Python

set "API_URL=http://127.0.0.1:4100/api"
set "GAME_ID=local"
set "PLAYER_ID=me"
set "PLAYER_TOKEN=local"
set "PYTHONIOENCODING=utf-8"
set "PYTHONUNBUFFERED=1"
if /i "%~2"=="me2" set "PLAYER_ID=me2" & set "PLAYER_TOKEN=local2"
if /i "%~2"=="me3" set "PLAYER_ID=me3" & set "PLAYER_TOKEN=local3"
if /i "%~2"=="me4" set "PLAYER_ID=me4" & set "PLAYER_TOKEN=local4"

set "BOT=%~1"
if "%BOT%"=="" set "BOT=bots\bot.py"
if not exist "%BOT%" (
  echo Khong tim thay file bot: %BOT%
  pause
  exit /b 1
)

rem Uu tien Python di kem bo luyen tap, sau do moi den Python cai tren may ("py" cua python.org, roi "python")
set "PY="
if exist "%~dp0runtime\python\python.exe" set "PY="%~dp0runtime\python\python.exe""
if not defined PY (
  where py >nul 2>nul && set "PY=py -3"
)
if not defined PY (
  where python >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo Chua cai Python 3. Tai tai https://www.python.org/downloads/ va tick "Add python.exe to PATH".
  pause
  exit /b 1
)

echo Chay %BOT% voi PLAYER_ID=%PLAYER_ID% bang %PY%. Dong cua so nay de dung bot.
echo.
%PY% -X utf8 -u "%BOT%"
echo.
echo Bot da dung.
pause
