@echo off
cd /d "%~dp0deepagents_lab"
echo Starting Paper Reader Python Service...
if exist ".venv\Scripts\python.exe" (
    .venv\Scripts\python.exe -m deepagents_lab.web.api --host 127.0.0.1 --port 8000
) else (
    python -m deepagents_lab.web.api --host 127.0.0.1 --port 8000
)
if %errorlevel% neq 0 (
    echo [ERROR] Server exited with code %errorlevel%
    pause
)