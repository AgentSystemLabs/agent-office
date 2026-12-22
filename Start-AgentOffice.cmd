@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
set "NODE_OPTIONS="
set "NODE_PATH="
set "OPENAI_API_KEY="
set "CODEX_API_KEY="
set "OPENAI_BASE_URL="
set "CODEX_HOME="
set "FEIYU_API_KEY="
set "AGENT_OFFICE_PASSWORD="
set "AGENT_OFFICE_CLAIM_TOKEN="
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo 找不到 Node.js。請先安裝 Node.js 24，再開啟辦公室。
  pause
  exit /b 1
)
if /i "%~1"=="en" (
  node.exe "%~dp0bin\local-office.cjs" en
) else (
  node.exe "%~dp0bin\local-office.cjs"
)
if errorlevel 1 (
  pause
  exit /b 1
)
