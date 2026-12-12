@echo off
title FastBooks
cd /d "%~dp0"
where node >nul 2>nul || (echo FastBooks needs Node.js 24 or newer from https://nodejs.org & pause & exit /b 1)
node --disable-warning=ExperimentalWarning src\main.js
if errorlevel 1 pause
