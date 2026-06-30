param(
  [int]$RequestedPort = 3010
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$LogDir = Join-Path $ProjectRoot "storage\logs\local-startup"
$Timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$StartLog = Join-Path $LogDir "start-$Timestamp.log"
$FrontendLog = Join-Path $LogDir "frontend-$Timestamp.log"
$FrontendPidFile = Join-Path $LogDir "frontend.pid"
$FrontendUrlFile = Join-Path $LogDir "frontend.url"
$ApiPort = 3001
$DockerCheckTimeoutSec = 20
$ComposeTimeoutSec = 240
$FrontendTimeoutSec = 75
$FrontendMaxAttempts = 6
$FrontendWindowTitle = "Fiscal Admin Frontend"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
Set-Content -Path $StartLog -Value "" -Encoding UTF8

function Write-Log {
  param(
    [string]$Message,
    [string]$Level = "INFO"
  )

  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Level, $Message
  Write-Host $line
  Add-Content -Path $StartLog -Value $line -Encoding UTF8
}

function Fail-Startup {
  param([string]$Message)

  Write-Host ""
  Write-Host "==================================================" -ForegroundColor Red
  Write-Host $Message -ForegroundColor Red
  Write-Host "==================================================" -ForegroundColor Red
  Write-Log $Message "ERROR"
  exit 1
}

function Stop-ExistingFrontendProcesses {
  $processes = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.Name -eq "powershell.exe" -and $_.CommandLine -like "*run-frontend-local.ps1*") -or
    ($_.Name -eq "node.exe" -and $_.CommandLine -like "*apps\\fiscal-admin*next*dev*")
  }

  foreach ($process in $processes) {
    try {
      Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
      Write-Log "Processo antigo de frontend encerrado: PID $($process.ProcessId)"
    } catch {
      Write-Log "WARN: falha ao encerrar processo antigo de frontend PID $($process.ProcessId): $($_.Exception.Message)" "WARN"
    }
  }
}

function Get-ProcessDetailsById {
  param([int]$ProcessId)

  return Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
}

function Test-CommandExists {
  param([string]$CommandName)

  return $null -ne (Get-Command $CommandName -ErrorAction SilentlyContinue)
}

function Read-EnvFile {
  param([string]$Path)

  $values = @{}
  foreach ($line in Get-Content -Path $Path) {
    if ([string]::IsNullOrWhiteSpace($line)) {
      continue
    }

    $trimmed = $line.Trim()
    if ($trimmed.StartsWith("#")) {
      continue
    }

    $separator = $line.IndexOf("=")
    if ($separator -lt 0) {
      continue
    }

    $key = $line.Substring(0, $separator).Trim()
    $value = $line.Substring($separator + 1).Trim()
    $values[$key] = $value
  }

  return $values
}

function Test-FrontendLauncherAvailable {
  return (Test-CommandExists -CommandName "pnpm.cmd") -or (Test-CommandExists -CommandName "corepack")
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
    Add-Content -Path $StartLog -Value $Result.StdOut -Encoding UTF8
  }
  if (-not [string]::IsNullOrWhiteSpace($Result.StdErr)) {
    Add-Content -Path $StartLog -Value $Result.StdErr -Encoding UTF8
  }
}

function Test-PortAvailable {
  param([int]$Port)

  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
  try {
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    try {
      $listener.Stop()
    } catch {
    }
  }
}

function Resolve-FrontendPort {
  param([int]$InitialPort)

  $port = $InitialPort
  while ($true) {
    if (Test-PortAvailable -Port $port) {
      return $port
    }

    $connection = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $connection) {
      Write-Log "Porta $port ocupada, mas sem listener identificavel. Tentando a proxima." "WARN"
      $port++
      continue
    }

    $processInfo = Get-ProcessDetailsById -ProcessId $connection.OwningProcess
    $commandLine = $processInfo.CommandLine
    if ($processInfo -and (
        ($processInfo.Name -eq "powershell.exe" -and $commandLine -like "*run-frontend-local.ps1*") -or
        ($processInfo.Name -eq "node.exe" -and $commandLine -like "*apps\\fiscal-admin*")
      )) {
      Write-Log "Porta $port ocupada por processo antigo do frontend do projeto. Encerrando PID $($processInfo.ProcessId)."
      try {
        Stop-Process -Id $processInfo.ProcessId -Force -ErrorAction Stop
        Start-Sleep -Seconds 2
        continue
      } catch {
        Write-Log "WARN: falha ao encerrar PID $($processInfo.ProcessId) na porta ${port}: $($_.Exception.Message)" "WARN"
      }
    } else {
      $ownerDescription = if ($processInfo) { "$($processInfo.Name) PID $($processInfo.ProcessId)" } else { "PID $($connection.OwningProcess)" }
      Write-Log "Porta $port ocupada por outro processo ($ownerDescription). Tentando a proxima." "WARN"
    }

    $port++
  }
}

function Get-FreePort {
  param([int]$InitialPort)

  $port = $InitialPort
  while (-not (Test-PortAvailable -Port $port)) {
    Write-Log "Porta $port ocupada. Tentando a proxima."
    $port++
  }

  return $port
}

function Test-UrlReady {
  param(
    [string]$Url,
    [int]$TimeoutSec,
    [int]$DelayMs = 2000
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5
      if ($response.StatusCode -ge 200) {
        return $true
      }
    } catch {
      if ($_.Exception.Response) {
        return $true
      }
    }

    Start-Sleep -Milliseconds $DelayMs
  }

  return $false
}

Write-Log "Startup solicitado em $ProjectRoot"
Write-Log "Porta inicial pedida para o frontend: $RequestedPort"
Remove-Item -Path $FrontendPidFile, $FrontendUrlFile -Force -ErrorAction SilentlyContinue
Stop-ExistingFrontendProcesses

if (-not (Test-Path (Join-Path $ProjectRoot ".env"))) {
  Fail-Startup "ABORTADO: arquivo .env nao encontrado na raiz do projeto."
}

foreach ($commandName in @("docker", "node")) {
  if (-not (Test-CommandExists -CommandName $commandName)) {
    Fail-Startup "ABORTADO: comando obrigatorio '$commandName' nao encontrado no PATH."
  }
}
if (-not (Test-FrontendLauncherAvailable)) {
  Fail-Startup "ABORTADO: nenhum launcher valido para o frontend foi encontrado. Exigido pnpm.cmd ou corepack."
}

$envValues = Read-EnvFile -Path (Join-Path $ProjectRoot ".env")
$emailTestMode = $envValues["EMAIL_TEST_MODE"]
$allowRealRecipients = $envValues["EMAIL_ALLOW_REAL_RECIPIENTS"]

Write-Log "EMAIL_TEST_MODE=$emailTestMode"
Write-Log "EMAIL_ALLOW_REAL_RECIPIENTS=$allowRealRecipients"

if ($emailTestMode -ne "true" -or $allowRealRecipients -ne "false") {
  Fail-Startup "ABORTADO: risco de envio real de e-mail. Exigido EMAIL_TEST_MODE=true e EMAIL_ALLOW_REAL_RECIPIENTS=false."
}

if ($envValues.ContainsKey("API_PORT") -and $envValues["API_PORT"] -match "^\d+$") {
  $ApiPort = [int]$envValues["API_PORT"]
}

$ApiUrl = "http://localhost:$ApiPort"
$FrontendPort = Resolve-FrontendPort -InitialPort $RequestedPort
$FrontendUrl = "http://localhost:$FrontendPort"

Write-Log "API local esperada em $ApiUrl"
Write-Log "Frontend local selecionado em $FrontendUrl"

$dockerCheck = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("info", "--format", "{{.ServerVersion}}") `
  -TimeoutSec $DockerCheckTimeoutSec `
  -FriendlyCommand "docker info --format {{.ServerVersion}}"
Write-CommandResult -Result $dockerCheck

if ($dockerCheck.TimedOut) {
  Fail-Startup "ABORTADO: Docker Desktop nao esta respondendo. Comando travado: docker info --format {{.ServerVersion}}. Sugestao: reinicie o Docker Desktop."
}
if ($dockerCheck.ExitCode -ne 0) {
  Fail-Startup "ABORTADO: Docker Desktop/Engine nao esta disponivel. Comando: docker info --format {{.ServerVersion}}."
}

Write-Log "Docker respondeu com sucesso."

$composeUp = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("compose", "up", "-d", "postgres", "redis", "api", "worker") `
  -TimeoutSec $ComposeTimeoutSec `
  -FriendlyCommand "docker compose up -d postgres redis api worker"
Write-CommandResult -Result $composeUp

if ($composeUp.TimedOut) {
  Fail-Startup "ABORTADO: Docker Desktop nao esta respondendo. Comando travado: docker compose up -d postgres redis api worker. Sugestao: reinicie o Docker Desktop."
}
if ($composeUp.ExitCode -ne 0) {
  Fail-Startup "ABORTADO: falha ao executar docker compose up -d postgres redis api worker. Consulte $StartLog."
}

Write-Log "Docker Compose subiu postgres, redis, api e worker."

$composePs = Invoke-LoggedProcess -FilePath "docker" `
  -ArgumentList @("compose", "ps") `
  -TimeoutSec 30 `
  -FriendlyCommand "docker compose ps"
Write-CommandResult -Result $composePs

if ($composePs.TimedOut) {
  Write-Log "WARN: docker compose ps nao respondeu em tempo habil." "WARN"
} elseif ($composePs.ExitCode -ne 0) {
  Write-Log "WARN: docker compose ps retornou codigo $($composePs.ExitCode)." "WARN"
} else {
  Write-Log "docker compose ps registrado no log."
}

try {
  if (-not (Test-UrlReady -Url "$ApiUrl/health" -TimeoutSec 90 -DelayMs 3000)) {
    Fail-Startup "ABORTADO: API nao respondeu em $ApiUrl/health apos aguardar a inicializacao do backend."
  }

  $apiHealth = Invoke-WebRequest -Uri "$ApiUrl/health" -UseBasicParsing -TimeoutSec 10
  Write-Log "API respondeu em /health com status $($apiHealth.StatusCode)."
  if ($apiHealth.Content) {
    Add-Content -Path $StartLog -Value $apiHealth.Content -Encoding UTF8
  }
} catch {
  Fail-Startup "ABORTADO: API nao respondeu em $ApiUrl/health. Motivo: $($_.Exception.Message)"
}

Write-Log "Iniciando frontend local em janela separada."
$frontendScript = Join-Path $PSScriptRoot "run-frontend-local.ps1"
$frontendProcess = $null
$frontendReady = $false
$attempt = 0

while (-not $frontendReady -and $attempt -lt $FrontendMaxAttempts) {
  $attempt++
  $FrontendUrl = "http://localhost:$FrontendPort"
  $FrontendLog = Join-Path $LogDir "frontend-$Timestamp-port-$FrontendPort.log"
  $frontendArgumentLine = @(
    "-NoProfile",
    "-ExecutionPolicy Bypass",
    "-NoExit",
    "-File `"$frontendScript`"",
    "-ProjectRoot `"$ProjectRoot`"",
    "-Port $FrontendPort",
    "-ApiUrl `"$ApiUrl`"",
    "-LogFile `"$FrontendLog`"",
    "-WindowTitle `"$FrontendWindowTitle`""
  ) -join " "

  Write-Log "Tentativa $attempt de frontend em $FrontendUrl"
  $frontendProcess = Start-Process -FilePath "powershell.exe" `
    -ArgumentList $frontendArgumentLine `
    -WorkingDirectory $ProjectRoot `
    -PassThru

  $frontendProcess.Id | Set-Content -Path $FrontendPidFile -Encoding UTF8
  Write-Log "PID do frontend salvo em ${FrontendPidFile}: $($frontendProcess.Id)"

  if (Test-UrlReady -Url $FrontendUrl -TimeoutSec $FrontendTimeoutSec) {
    $frontendReady = $true
    break
  }

  Write-Log "Frontend nao respondeu utilmente em $FrontendUrl na tentativa $attempt. Encerrando processo e tentando proxima porta." "WARN"
  try {
    Stop-Process -Id $frontendProcess.Id -Force -ErrorAction Stop
  } catch {
    Write-Log "WARN: nao foi possivel encerrar PID $($frontendProcess.Id): $($_.Exception.Message)" "WARN"
  }
  Remove-Item -Path $FrontendPidFile -Force -ErrorAction SilentlyContinue
  $FrontendPort = Resolve-FrontendPort -InitialPort ($FrontendPort + 1)
}

if (-not $frontendReady) {
  Write-Log "Frontend nao respondeu apos $FrontendMaxAttempts tentativas. Verifique o ultimo log em $FrontendLog." "ERROR"
  Write-Host ""
  Write-Host "Frontend nao respondeu apos $FrontendMaxAttempts tentativas." -ForegroundColor Red
  Write-Host "Ultimo log do frontend: $FrontendLog" -ForegroundColor Red
  exit 1
}

$FrontendUrl | Set-Content -Path $FrontendUrlFile -Encoding UTF8
Write-Log "Frontend respondeu em $FrontendUrl"
Write-Log "URL final salva em $FrontendUrlFile"

Start-Process $FrontendUrl | Out-Null
Write-Log "Navegador aberto em $FrontendUrl"

Write-Host ""
Write-Host "Sistema iniciado." -ForegroundColor Green
Write-Host "Docker: OK"
Write-Host "API: $ApiUrl"
Write-Host "Frontend: $FrontendUrl"
Write-Host "Frontend PID: $($frontendProcess.Id)"
Write-Host "Log start: $StartLog"
Write-Host "Log frontend: $FrontendLog"
