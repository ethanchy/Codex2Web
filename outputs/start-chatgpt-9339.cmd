@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "C2W_MODE=check"
if "%~1"=="" set "C2W_MODE=start"
if /i "%~1"=="--shortcut" set "C2W_MODE=shortcut"
set "C2W_CMD=%~f0"
set "C2W_PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
"%C2W_PS%" -NoLogo -NoProfile -NonInteractive -Command ^
  "$ErrorActionPreference='Stop';" ^
  "try {" ^
  "  $pkg=Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1;" ^
  "  if(!$pkg){throw 'Install the Windows ChatGPT desktop app (OpenAI.Codex) for this user first.'};" ^
  "  $exe=Join-Path $pkg.InstallLocation 'app\ChatGPT.exe';" ^
  "  if(!(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'ChatGPT.exe not found in the installed package. The package layout may have changed.'};" ^
  "  if($env:C2W_MODE -eq 'shortcut'){" ^
  "    $dir=[IO.Path]::GetDirectoryName($env:C2W_CMD); $link=Join-Path $dir 'ChatGPT (9339).lnk';" ^
  "    $exists=Test-Path -LiteralPath $link;" ^
  "    if($exists -and ((Get-Item -Force -LiteralPath $link).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Refusing to replace a linked file.'};" ^
  "    $shell=New-Object -ComObject WScript.Shell; $s=$shell.CreateShortcut($link);" ^
  "    if($exists -and ($s.TargetPath -ne $env:C2W_CMD -or $s.Arguments)){throw 'A different shortcut already exists. Rename it first.'};" ^
  "    $s.TargetPath=$env:C2W_CMD; $s.WorkingDirectory=$dir; $s.IconLocation=$exe+',0';" ^
  "    $s.Description='Start ChatGPT on 127.0.0.1:9339 without starting the gateway'; $s.Save();" ^
  "    Write-Output ('Shortcut ready: '+$link); exit 0;" ^
  "  };" ^
  "  function Read-State {" ^
  "    $ports=@(Get-NetTCPConnection -State Listen | Where-Object LocalPort -eq 9339);" ^
  "    $apps=@(Get-Process -Name ChatGPT -ErrorAction SilentlyContinue);" ^
  "    if($ports.Count){" ^
  "      foreach($p in $ports){" ^
  "        if($p.LocalAddress -notin @('127.0.0.1','::1')){throw 'Port 9339 is not loopback-only. Check the listener before continuing.'};" ^
  "        if($p.OwningProcess -notin $apps.Id){throw 'Port 9339 is in use by another program. Nothing was stopped.'};" ^
  "      }; return 'ready';" ^
  "    }; if($apps.Count){return 'running'}; return 'closed';" ^
  "  };" ^
  "  $state=Read-State;" ^
  "  if($env:C2W_MODE -eq 'check'){Write-Output ('Check only: '+$exe+'; state='+$state+'; target=127.0.0.1:9339'); exit 0};" ^
  "  if($state -eq 'ready'){Write-Output 'ChatGPT is already listening on loopback port 9339.'; exit 0};" ^
  "  if($state -eq 'running'){throw 'ChatGPT is already running without port 9339. Save your work, fully quit ChatGPT (including the tray), then run this launcher again.'};" ^
  "  Write-Output 'Starting ChatGPT on 127.0.0.1:9339 ...';" ^
  "  Start-Process -FilePath $exe -WorkingDirectory (Split-Path -Parent $exe) -ArgumentList @('--remote-debugging-address=127.0.0.1','--remote-debugging-port=9339');" ^
  "  $timer=[Diagnostics.Stopwatch]::StartNew();" ^
  "  do {Start-Sleep -Milliseconds 750; if((Read-State) -eq 'ready'){exit 0}} while ($timer.Elapsed.TotalSeconds -lt 20);" ^
  "  throw 'ChatGPT did not open port 9339 in time. Check the desktop app and retry with --check.';" ^
  "} catch {Write-Host $_.Exception.Message; exit 1}"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" if "%C2W_MODE%"=="start" pause
exit /b %RC%
