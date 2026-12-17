@echo off
setlocal EnableExtensions
chcp 65001 >nul
title Focus Card 一键启动
cd /d "%~dp0"

set "PORT=8795"
set "URL=http://127.0.0.1:%PORT%/"

rem 查找 Node.js：先查 PATH，再查 WorkBuddy 自带运行时与常见安装目录
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE (
  for /f "delims=" %%d in ('dir /b /ad /o-n "%USERPROFILE%\.workbuddy\binaries\node\versions" 2^>nul') do (
    if not defined NODE_EXE if exist "%USERPROFILE%\.workbuddy\binaries\node\versions\%%d\node.exe" set "NODE_EXE=%USERPROFILE%\.workbuddy\binaries\node\versions\%%d\node.exe"
  )
)
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Program Files (x86)\nodejs\node.exe" set "NODE_EXE=C:\Program Files (x86)\nodejs\node.exe"
if not defined NODE_EXE goto no_node

netstat -an | findstr /r /c:":%PORT% .*LISTENING" >nul
if not errorlevel 1 goto open

if exist ".env" (
  echo 使用本目录的 .env 启动 AI 服务
  start "Focus Card 本地服务" /min "%NODE_EXE%" "--env-file=.env" "api\dev-server.js" --host 127.0.0.1 --port %PORT%
) else (
  echo 未找到 .env，请在设置中填写智谱 API 密钥。
  start "Focus Card 本地服务" /min "%NODE_EXE%" "api\dev-server.js" --host 127.0.0.1 --port %PORT%
)

set /a TRIES=0
:wait
curl -s -o nul --max-time 1 "%URL%"
if not errorlevel 1 goto open
set /a TRIES+=1
if %TRIES% GEQ 20 goto fail
ping -n 2 127.0.0.1 >nul
goto wait

:open
curl -fsS --max-time 3 "%URL%api/status" | findstr /L /c:"1.9.2" >nul
if errorlevel 1 (
  echo 端口 %PORT% 上的服务未提供新版拆分功能。请先关闭旧版 Focus Card 本地服务窗口，再重新启动。
  pause
  exit /b 1
)
if defined FC_NO_OPEN goto done
start "" "%URL%"
echo 已打开 %URL%
echo 本地服务窗口已最小化到任务栏，不用时关闭它即可停止服务。
timeout /t 3 >nul
exit /b 0

:done
echo 服务已就绪：%URL%
exit /b 0

:no_node
echo [错误] 未找到 Node.js（已查 PATH、WorkBuddy 内置运行时与默认安装目录）。
echo 请安装 Node.js 22 或更高版本后重试；若已安装，请确认 node.exe 所在目录已加入 PATH。
pause
exit /b 1

:fail
echo [错误] 本地服务启动超时。请在项目目录手动运行：node --env-file-if-exists=.env api\dev-server.js --port %PORT%
pause
exit /b 1
