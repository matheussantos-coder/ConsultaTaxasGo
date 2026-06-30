param(
  [Parameter(Mandatory = $true)][string]$ProjectRoot,
  [Parameter(Mandatory = $true)][int]$Port,
  [Parameter(Mandatory = $true)][string]$ApiUrl,
  [Parameter(Mandatory = $true)][string]$LogFile,
  [string]$WindowTitle = "Fiscal Admin Frontend"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = "$WindowTitle : $Port"

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LogFile) | Out-Null
Set-Content -Path $LogFile -Value "" -Encoding UTF8

function Write-FrontendLog {
  param(
    [string]$Message,
    [string]$Level = "INFO"
  )

  $line = "[{0}] [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Level, $Message
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

function Remove-FrontendCache {
  $cachePaths = @(
    (Join-Path $ProjectRoot "apps/fiscal-admin/.next"),
    (Join-Path $ProjectRoot "apps/fiscal-admin/.next-runtime"),
    (Join-Path $ProjectRoot "apps/fiscal-admin/.next-runtime-dev"),
    (Join-Path $ProjectRoot "apps/fiscal-admin/.next-runtime-build"),
    (Join-Path $ProjectRoot ".turbo")
  )

  foreach ($cachePath in $cachePaths) {
    if (-not (Test-Path $cachePath)) {
      continue
    }

    try {
      Remove-Item -LiteralPath $cachePath -Recurse -Force -ErrorAction Stop
      Write-FrontendLog "Cache removido: $cachePath"
    } catch {
      Write-FrontendLog "Falha ao remover cache ${cachePath}: $($_.Exception.Message)" "WARN"
    }
  }
}

function Invoke-FrontendCommand {
  param(
    [Parameter(Mandatory = $true)][string]$MethodName,
    [Parameter(Mandatory = $true)][scriptblock]$Command
  )

  Write-FrontendLog "Tentando iniciar frontend com metodo: $MethodName"
  & $Command
  $exitCode = $LASTEXITCODE

  if ($exitCode -eq $null) {
    $exitCode = 0
  }

  $logLevel = if ($exitCode -eq 0) { "INFO" } else { "WARN" }
  Write-FrontendLog "Metodo finalizado: $MethodName (exit code $exitCode)" $logLevel
  return $exitCode
}

Write-FrontendLog "Starting frontend on http://localhost:$Port"
Write-FrontendLog "API URL $ApiUrl"

Set-Location $ProjectRoot
$env:PORT = "$Port"
$env:FRONTEND_PORT = "$Port"
$env:NEXT_PUBLIC_API_URL = $ApiUrl
$env:API_BASE_URL = $ApiUrl

Remove-FrontendCache

Write-FrontendLog "Frontend local: http://localhost:$Port"
Write-FrontendLog "API local: $ApiUrl"
Write-FrontendLog "Log: $LogFile"

$pnpmCmd = (Get-Command "pnpm.cmd" -ErrorAction SilentlyContinue).Source
$corepackCmd = (Get-Command "corepack" -ErrorAction SilentlyContinue).Source

$methods = @()
if ($pnpmCmd) {
  $methods += @{
    Name = "pnpm.cmd exec next dev"
    Command = {
      & $pnpmCmd --filter @fiscal/admin exec next dev --port $Port 2>&1 | Tee-Object -FilePath $LogFile -Append
    }
  }
  $methods += @{
    Name = "cmd.exe /c pnpm.cmd exec next dev"
    Command = {
      & cmd.exe /d /c "pnpm.cmd --filter @fiscal/admin exec next dev --port $Port" 2>&1 | Tee-Object -FilePath $LogFile -Append
    }
  }
}

if ($corepackCmd) {
  $methods += @{
    Name = "corepack pnpm exec next dev"
    Command = {
      & $corepackCmd pnpm --filter @fiscal/admin exec next dev --port $Port 2>&1 | Tee-Object -FilePath $LogFile -Append
    }
  }
}

$lastExitCode = 1
foreach ($method in $methods) {
  $lastExitCode = Invoke-FrontendCommand -MethodName $method.Name -Command $method.Command
  if ($lastExitCode -eq 0) {
    break
  }
}

Write-Host ""
Write-Host "O processo do frontend foi encerrado. Codigo: $lastExitCode"
Write-Host "Log: $LogFile"
exit $lastExitCode
