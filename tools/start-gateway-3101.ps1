$root = Split-Path -Parent $PSScriptRoot
Get-Content (Join-Path $root ".env") | ForEach-Object {
  if ($_ -match '^\s*([^#=]+)=(.*)$') {
    $name = $matches[1].Trim()
    $value = $matches[2]
    Set-Item -Path ("env:" + $name) -Value $value
  }
}

$env:API_PORT = "3101"
pnpm.cmd --filter @fiscal/gateway-api start
