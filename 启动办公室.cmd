@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
where node.exe >nul 2>nul || (echo Please install Node.js 24 & pause & exit /b 1)
if not exist "node_modules\@lydell\node-pty\index.js" (
  call npm ci --no-fund --no-audit
  if errorlevel 1 goto fail
)
if not exist "dist\server\server\m1.js" goto build
if exist "dist\public\m1.html" goto run
:build
call npm run build
if errorlevel 1 goto fail
:run
node bin\agent-office.js --m1 %*
if errorlevel 1 goto fail
exit /b 0
:fail
echo Office stopped. Check the error above.
pause
exit /b 1
