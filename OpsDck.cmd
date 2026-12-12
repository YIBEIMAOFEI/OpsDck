@echo off
setlocal
pushd "%~dp0" || (
    echo Cannot open the OpsDck folder.
    pause
    exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -File ".\Start-OpsDck.ps1" %*
set "result=%ERRORLEVEL%"
popd
if not "%result%"=="0" if "%~1"=="" (
    echo If PowerShell blocked the launcher, ask your administrator about local scripts.
    pause
)
exit /b %result%
