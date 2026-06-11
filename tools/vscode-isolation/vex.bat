@echo off
setlocal

set "CODE_BIN=C:\Users\mathe\AppData\Local\Programs\Microsoft VS Code\bin\code.cmd"
set "WORKSPACE=D:\Projetos\vex"
set "USER_DATA_DIR=C:\VSCodeProfiles\vex\data"
set "EXTENSIONS_DIR=C:\VSCodeProfiles\vex\exts"

if not exist "%USER_DATA_DIR%" mkdir "%USER_DATA_DIR%"
if not exist "%EXTENSIONS_DIR%" mkdir "%EXTENSIONS_DIR%"

if not exist "%WORKSPACE%" (
  echo Ajuste o path WORKSPACE em vex.bat antes do primeiro uso.
  exit /b 1
)

call "%CODE_BIN%" "%WORKSPACE%" ^
  --user-data-dir "%USER_DATA_DIR%" ^
  --extensions-dir "%EXTENSIONS_DIR%" ^
  --new-window
