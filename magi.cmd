@echo off
REM MAGI MCP launcher.
REM Keeps client configs stable while the real entry point moves.
REM   stdio (default): magi.cmd
REM   http:            magi.cmd --transport http --port 8765
setlocal
node "C:\AI\magi-vscode\dist\mcp\server.js" %*
exit /b %ERRORLEVEL%
