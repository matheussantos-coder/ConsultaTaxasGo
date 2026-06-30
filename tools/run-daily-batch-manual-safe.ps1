$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $projectRoot "storage\reports\daily\manual-trigger"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$logPath = Join-Path $logDir "run-daily-batch-manual-safe-$timestamp.log"

function Write-Log {
  param(
    [Parameter(Mandatory = $true)]
    [string]$Message
  )

  $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz"), $Message
  Write-Host $line
  Add-Content -Path $script:logPath -Value $line
}

function Run-Command {
  param(
    [Parameter(Mandatory = $true)]
    [string]$FilePath,
    [Parameter(Mandatory = $true)]
    [string[]]$Arguments
  )

  $output = & $FilePath @Arguments 2>&1
  $text = ($output | ForEach-Object { $_.ToString() }) -join [Environment]::NewLine
  if ($text) {
    Add-Content -Path $script:logPath -Value $text
  }
  if ($LASTEXITCODE -ne 0) {
    throw "$FilePath $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
  }
  return $text
}

function Assert-EnvValue {
  param(
    [Parameter(Mandatory = $true)]
    [hashtable]$Map,
    [Parameter(Mandatory = $true)]
    [string]$Key,
    [Parameter(Mandatory = $true)]
    [string]$Expected
  )

  $actual = [string]($Map[$Key])
  if ($actual -ne $Expected) {
    throw "$Key must be '$Expected'; received '$actual'"
  }
  Write-Log "Validated $Key=$actual"
}

function Get-QueueSnapshot {
  $raw = Run-Command -FilePath "docker" -Arguments @("compose", "exec", "-T", "worker", "node", "/app/tools/inspect-queues.cjs")
  $json = $raw | ConvertFrom-Json
  return $json
}

New-Item -ItemType Directory -Path $logDir -Force | Out-Null
Set-Location $projectRoot

Write-Log "Manual safe batch trigger started"
Write-Log "Project root: $projectRoot"

$dockerPs = Run-Command -FilePath "docker" -Arguments @("ps", "--format", "{{.Names}}")
if (-not $dockerPs) {
  throw "docker ps returned no running containers"
}
Write-Log "Docker is running"

$workerContainer = Run-Command -FilePath "docker" -Arguments @("compose", "ps", "-q", "worker")
if (-not $workerContainer.Trim()) {
  throw "worker container is not running"
}
Write-Log "Worker container is active"

$envRaw = Run-Command -FilePath "docker" -Arguments @(
  "compose", "exec", "-T", "worker", "sh", "-lc",
  "printenv EMAIL_TEST_MODE EMAIL_ALLOW_REAL_RECIPIENTS DAILY_BATCH_MAX_CLIENTS_PER_CITY DAILY_BATCH_DRY_RUN"
)

$envLines = $envRaw -split "\r?\n" | Where-Object { $_ -ne "" }
if ($envLines.Count -lt 4) {
  throw "Unable to read expected environment variables from worker container"
}

$envMap = @{
  EMAIL_TEST_MODE = $envLines[0].Trim()
  EMAIL_ALLOW_REAL_RECIPIENTS = $envLines[1].Trim()
  DAILY_BATCH_MAX_CLIENTS_PER_CITY = $envLines[2].Trim()
  DAILY_BATCH_DRY_RUN = $envLines[3].Trim()
}

Assert-EnvValue -Map $envMap -Key "EMAIL_TEST_MODE" -Expected "true"
Assert-EnvValue -Map $envMap -Key "EMAIL_ALLOW_REAL_RECIPIENTS" -Expected "false"
Assert-EnvValue -Map $envMap -Key "DAILY_BATCH_MAX_CLIENTS_PER_CITY" -Expected "0"
Assert-EnvValue -Map $envMap -Key "DAILY_BATCH_DRY_RUN" -Expected "true"

$queuesBefore = Get-QueueSnapshot
$dailyQueueBefore = $queuesBefore.queues | Where-Object { $_.queue -eq "daily-tax-batch" } | Select-Object -First 1
if (-not $dailyQueueBefore) {
  throw "daily-tax-batch queue snapshot not found"
}

Write-Log ("Queue before trigger: waiting={0} active={1} completed={2} failed={3} delayed={4}" -f `
  $dailyQueueBefore.waiting, $dailyQueueBefore.active, $dailyQueueBefore.completed, $dailyQueueBefore.failed, $dailyQueueBefore.delayed)

if ([int]$dailyQueueBefore.active -gt 0) {
  throw "daily-tax-batch already active; aborting manual trigger"
}

$triggerCommand = "docker compose exec worker node /app/tools/run-daily-tax-batch-now.cjs --dry-run --force"
Write-Log "Executing: $triggerCommand"
$triggerRaw = Run-Command -FilePath "docker" -Arguments @(
  "compose", "exec", "-T", "worker", "node", "/app/tools/run-daily-tax-batch-now.cjs", "--dry-run", "--force"
)
$triggerJson = $triggerRaw | ConvertFrom-Json
Write-Log ("Trigger result: queue={0} jobId={1} dryRun={2}" -f $triggerJson.queue, $triggerJson.jobId, $triggerJson.dryRun)

$queuesAfter = Get-QueueSnapshot
$dailyQueueAfter = $queuesAfter.queues | Where-Object { $_.queue -eq "daily-tax-batch" } | Select-Object -First 1
if ($dailyQueueAfter) {
  Write-Log ("Queue after trigger: waiting={0} active={1} completed={2} failed={3} delayed={4}" -f `
    $dailyQueueAfter.waiting, $dailyQueueAfter.active, $dailyQueueAfter.completed, $dailyQueueAfter.failed, $dailyQueueAfter.delayed)
}

Write-Log "Manual safe batch trigger finished successfully"
