@echo off
setlocal
set "installDir=%LOCALAPPDATA%\Programs\PosPrintBridge"
set "bridge=%installDir%\PosPrintBridge.exe"
set "runKey=HKCU\Software\Microsoft\Windows\CurrentVersion\Run"
set "uninstallKey=HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\PosPrintBridge"
if /i "%~1"=="-Uninstall" goto uninstall

if not exist "%~dp0PosPrintBridge.exe" (
    echo Extract all files from the ZIP to a folder, then run Install.cmd from that folder.
    goto failed
)
if not exist "%installDir%\." mkdir "%installDir%"
if not exist "%installDir%\." goto failed
taskkill /IM PosPrintBridge.exe /F >nul 2>&1
timeout /t 2 /nobreak >nul
copy /y "%~dp0PosPrintBridge.exe" "%bridge%" >nul
if errorlevel 1 (
    echo Could not replace the bridge. Close any other POS Print Bridge session and retry.
    goto failed
)
copy /y "%~dp0PosPrintBridge.png" "%installDir%\PosPrintBridge.png" >nul
if errorlevel 1 goto failed
copy /y "%~dp0Uninstall.cmd" "%installDir%\Uninstall.cmd" >nul
if errorlevel 1 goto failed
reg add "%runKey%" /v PosPrintBridge /t REG_SZ /d "\"%bridge%\" --autostart" /f >nul
if errorlevel 1 goto failed
reg add "%uninstallKey%" /v DisplayName /t REG_SZ /d "POS Print Bridge" /f >nul
reg add "%uninstallKey%" /v DisplayVersion /t REG_SZ /d "1.0.0" /f >nul
reg add "%uninstallKey%" /v Publisher /t REG_SZ /d "Hiremath Web Studio" /f >nul
reg add "%uninstallKey%" /v InstallLocation /t REG_SZ /d "%installDir%" /f >nul
reg add "%uninstallKey%" /v DisplayIcon /t REG_SZ /d "%bridge%" /f >nul
reg add "%uninstallKey%" /v UninstallString /t REG_SZ /d "\"%installDir%\Uninstall.cmd\"" /f >nul
reg add "%uninstallKey%" /v NoModify /t REG_DWORD /d 1 /f >nul
reg add "%uninstallKey%" /v NoRepair /t REG_DWORD /d 1 /f >nul
start "" "%bridge%"
if errorlevel 1 goto failed
echo POS Print Bridge installed. Its key window is open; use Copy to pair this PC.
pause
exit /b 0

:uninstall
if exist "%installDir%\Uninstall.cmd" (
    call "%installDir%\Uninstall.cmd"
    exit /b 0
)
taskkill /IM PosPrintBridge.exe /F >nul 2>&1
timeout /t 2 /nobreak >nul
if exist "%bridge%" (
    del "%bridge%"
    if exist "%bridge%" (
        echo Could not remove the bridge executable. Retry after closing the running bridge.
        goto failed
    )
)
reg query "%runKey%" /v PosPrintBridge >nul 2>&1
if not errorlevel 1 (
    reg delete "%runKey%" /v PosPrintBridge /f >nul
    if errorlevel 1 goto failed
)
reg delete "%uninstallKey%" /f >nul 2>&1
if exist "%installDir%\." rmdir "%installDir%" 2>nul
echo POS Print Bridge removed. Its settings and logs are retained.
pause
exit /b 0

:failed
echo POS Print Bridge setup could not finish.
pause
exit /b 1
