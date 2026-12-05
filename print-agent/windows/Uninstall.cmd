@echo off
setlocal
set "installDir=%LOCALAPPDATA%\Programs\PosPrintBridge"
set "runKey=HKCU\Software\Microsoft\Windows\CurrentVersion\Run"
set "uninstallKey=HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\PosPrintBridge"
set "cleanup=%TEMP%\PosPrintBridge-Remove-%RANDOM%-%RANDOM%.cmd"

reg delete "%runKey%" /v PosPrintBridge /f >nul 2>&1
reg delete "%uninstallKey%" /f >nul 2>&1
taskkill /IM PosPrintBridge.exe /F >nul 2>&1

(
  echo @echo off
  echo timeout /t 2 /nobreak ^>nul
  echo cd /d "%TEMP%"
  echo if exist "%installDir%\." rmdir /s /q "%installDir%"
  echo del "%%~f0"
) > "%cleanup%"
start "" /min "%ComSpec%" /d /c call "%cleanup%"
echo POS Print Bridge is uninstalled. Its saved key and logs are kept in Local AppData.
exit /b 0
