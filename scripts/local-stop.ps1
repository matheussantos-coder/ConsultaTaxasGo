param()

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogDir = Join-Path $ProjectRoot "storage\logs\local-startup"
$Timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$StopLog = Join-Path $LogDir "stop-$Timestamp.log"
$FrontendPidFile = Join-Path $LogDir "frontend.pid"
$FrontendUrlFile = Join-Path $LogDir "frontend.url"
$DockerTimeoutSec = 120
$DockerCheckTimeoutSec = 20
$FrontendWindowTitle = "Fiscal Admin Frontend"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Content -Path $StopLog -Value "" -Encoding UTF8

function Write-Log {
  param(
    [string]$Message,
    [string]$Level = "INFO"
  )

  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Level, $Message
  Write-Host $line
  Add-Content -Path $StopLog -Value $line -Encoding UTF8
}

function Invoke-LoggedProcess {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$ArgumentList = @(),
    [int]$TimeoutSec = 30,
    [Parameter(Mandatory = $true)][string]$FriendlyCommand,
    [string]$WorkingDirectory = $ProjectRoot
  )

  $stdoutFile = Join-Path $LogDir ("tmp-{0}-stdout.log" -f ([guid]::NewGuid().ToString("N")))
  $stderrFile = Join-Path $LogDir ("tmp-{0}-stderr.log" -f ([guid]::NewGuid().ToString("N")))
  $resolvedCommand = (Get-Command $FilePath -ErrorAction Stop).Source
  $escapedArgs = $ArgumentList | ForEach-Object {
    if ($_ -match '[\s"]') {
      '"' + ($_ -replace '"', '\"') + '"'
    } else {
      $_
    }
  }

  try {
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $resolvedCommand
    $startInfo.Arguments = [string]::Join(" ", $escapedArgs)
    $startInfo.WorkingDirectory = $WorkingDirectory
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.CreateNoWindow = $true

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo

    if (-not $process.Start()) {
      throw "Falha ao iniciar processo: $FriendlyCommand"
    }

    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()

    if (-not $process.WaitForExit($TimeoutSec * 1000)) {
      & taskkill /PID $process.Id /T /F | Out-Null
      $stdout = $stdoutTask.GetAwaiter().GetResult()
      $stderr = $stderrTask.GetAwaiter().GetResult()
      return [pscustomobject]@{
        TimedOut = $true
        ExitCode = $null
        StdOut = $stdout.TrimEnd()
        StdErr = $stderr.TrimEnd()
        FriendlyCommand = $FriendlyCommand
      }
    }

    $process.WaitForExit()
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    return [pscustomobject]@{
      TimedOut = $false
      ExitCode = $process.ExitCode
      StdOut = $stdout.TrimEnd()
      StdErr = $stderr.TrimEnd()
      FriendlyCommand = $FriendlyCommand
    }
  } finally {
    Remove-Item -Path $stdoutFile, $stderrFile -Force -ErrorAction SilentlyContinue
    if ($process) {
      $process.Dispose()
    }
  }
}

function Write-CommandResult {
  param([pscustomobject]$Result)

  if (-not [string]::IsNullOrWhiteSpace($Result.StdOut)) {
    Add-Content -Path $StopLog -Value $Result.StdOut -Encoding UTF8
  }
  if (-not [string]::IsNullOrWhiteSpace($Result.StdErr)) {
    Add-Content -Path $StopLog -Value $Result.StdErr -Encoding UTF8
  }
}

function Stop-FrontendProcessesByPattern {
  $processes = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -eq "powershell.exe" -and $_.CommandLine -like "*run-frontend-local.ps1*") -or
    ($_.Name -eq "node.exe" -and (
      $_.CommandLine -like "*apps\\fiscal-admin*next*dev*" -or
      $_.CommandLine -like "*next\\dist\\server\\lib\\start-server.js*"
    ))
  }

  foreach ($process in $processes) {
    try {
      & taskkill /PID $process.ProcessId /T /F | Out-Null
      Write-Log "Frontend local encerrado por padrao de comando. PID $($process.ProcessId)."
    } catch {
      Write-Log "WARN: nao foi possivel encerrar PID $($process.ProcessId) por padrao: $($_.Exception.Message)" "WARN"
    }
  }
}

function Stop-FrontendProcessByPort {
  param([int]$Port)

  $connections = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  foreach ($connection in $connections) {
    $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $($connection.OwningProcess)" -ErrorAction SilentlyContinue
    if (-not $processInfo) {
      continue
    }

    try {
      & taskkill /PID $processInfo.ProcessId /T /F | Out-Null
      Write-Log "Frontend local encerrado pela porta $Port. PID $($processInfo.ProcessId)."
    } catch {
      Write-Log "WARN: nao foi possivel encerrar PID $($processInfo.ProcessId) da porta ${Port}: $($_.Exception.Message)" "WARN"
    }

    if ($processInfo.ParentProcessId -and $processInfo.Name -eq "node.exe") {
      $parentProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($processInfo.ParentProcessId)" -ErrorAction SilentlyContinue
      if ($parentProcess -and (
          $parentProcess.CommandLine -like "*apps\\fiscal-admin*next*dev*" -or
          $parentProcess.CommandLine -like "*run-frontend-local.ps1*"
        )) {
        try {
          & taskkill /PID $parentProcess.ProcessId /T /F | Out-Null
          Write-Log "Processo pai do frontend encerrado pela porta $Port. PID $($parentProcess.ProcessId)."
        } catch {
          Write-Log "WARN: nao foi possivel encerrar o processo pai PID $($parentProcess.ProcessId) da porta ${Port}: $($_.Exception.Message)" "WARN"
        }
      }
    }
  }
}

Write-Log "Stop solicitado em $ProjectRoot"

$frontendStopped = $false
if (Test-Path $FrontendPidFile) {
  $frontendPidText = (Get-Content -Path $FrontendPidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($frontendPidText -match "^\d+$") {
    $frontendPid = [int]$frontendPidText
    $frontendProcess = Get-Process -Id $frontendPid -ErrorAction SilentlyContinue
    if ($frontendProcess) {
      Stop-Process -Id $frontendPid -Force
      Write-Log "Frontend local encerrado via PID $frontendPid."
      $frontendStopped = $true
    } else {
      Write-Log "PID salvo do frontend nao estava mais ativo: $frontendPid." "WARN"
    }
  } else {
    Write-Log "Arquivo frontend.pid invalido: $frontendPidText" "WARN"
  }
} else {
  Write-Log "Arquivo frontend.pid nao encontrado." "WARN"
}

if (Test-Path $FrontendUrlFile) {
  $frontendUrl = (Get-Content -Path $FrontendUrlFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
  if ($frontendUrl -match '^https?://[^:]+:(\d+)(/.*)?$') {
    Stop-FrontendProcessByPort -Port ([int]$Matches[1])
    $frontendStopped = $true
  }
}

Stop-FrontendProcessesByPattern

if (-not $frontendStopped) {
  $windowMatches = Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.MainWindowTitle -like "$FrontendWindowTitle*"
  }

  if ($windowMatches) {
    $windowMatches | ForEach-Object { Stop-Process -Id $_.Id -Force }
    Write-Log "Frontend local encerrado por titulo de janela."
    $frontendStopped = $true
  } else {
    Write-Log "Nenhuma janela ativa do frontend foi encontrada." "WARN"
  }
}

Remove-Item -Path $FrontendPidFile -Force -ErrorAction SilentlyContinue
Remove-Item -Path $FrontendUrlFile -Force -ErrorAction SilentlyContinue

$dockerCheck = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("info", "--format", "{{.ServerVersion}}") `
  -TimeoutSec $DockerCheckTimeoutSec `
  -FriendlyCommand "docker info --format {{.ServerVersion}}"
Write-CommandResult -Result $dockerCheck

if ($dockerCheck.TimedOut) {
  Write-Log "Docker Desktop nao respondeu. Comando travado: docker info --format {{.ServerVersion}}. Sugestao: reinicie o Docker Desktop." "ERROR"
  exit 1
}
if ($dockerCheck.ExitCode -ne 0) {
  Write-Log "Docker Desktop/Engine nao esta disponivel. Comando: docker info --format {{.ServerVersion}}." "ERROR"
  exit 1
}

Write-Log "Docker respondeu ao comando de parada."

$composeDown = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("compose", "down") `
  -TimeoutSec $DockerTimeoutSec `
  -FriendlyCommand "docker compose down"
Write-CommandResult -Result $composeDown

if ($composeDown.TimedOut) {
  Write-Log "Docker Desktop nao respondeu. Comando travado: docker compose down. Sugestao: reinicie o Docker Desktop." "ERROR"
  exit 1
}
if ($composeDown.ExitCode -ne 0) {
  Write-Log "docker compose down retornou codigo $($composeDown.ExitCode)." "ERROR"
  exit 1
}

Write-Log "docker compose down concluido."

$composePs = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("compose", "ps", "--all") `
  -TimeoutSec 30 `
  -FriendlyCommand "docker compose ps --all"
Write-CommandResult -Result $composePs

if ($composePs.TimedOut) {
  Write-Log "WARN: docker compose ps --all nao respondeu em tempo habil." "WARN"
} elseif ($composePs.ExitCode -ne 0) {
  Write-Log "WARN: docker compose ps --all retornou codigo $($composePs.ExitCode)." "WARN"
} else {
  Write-Log "Status final do compose registrado no log."
}

Write-Host ""
Write-Host "Sistema parado." -ForegroundColor Green
Write-Host "Frontend encerrado: $frontendStopped"
Write-Host "Log stop: $StopLog"
