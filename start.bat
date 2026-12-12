@echo off
chcp 65001 >nul
title CardGen Unified - مولد كروت الشحن
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed / Node.js غير مثبت
  echo Download it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)
node "%~dp0main.js" %*
pause
