@echo off
setlocal

set "CODE_BIN=C:\Users\mathe\AppData\Local\Programs\Microsoft VS Code\bin\code.cmd"
set "WORKSPACE=C:\Users\mathe\Sistemas_Criados\SistemaConsultaTaxas"
set "USER_DATA_DIR=C:\VSCodeProfiles\fiscal\data"
set "EXTENSIONS_DIR=C:\VSCodeProfiles\fiscal\exts"

if not exist "%USER_DATA_DIR%" mkdir "%USER_DATA_DIR%"
if not exist "%EXTENSIONS_DIR%" mkdir "%EXTENSIONS_DIR%"

call "%CODE_BIN%" "%WORKSPACE%" ^
  --user-data-dir "%USER_DATA_DIR%" ^
  --extensions-dir "%EXTENSIONS_DIR%" ^
  --new-window
