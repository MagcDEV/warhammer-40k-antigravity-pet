$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'Install Node.js 20 or later and add it to PATH first.'
  exit 1
}

node "$PSScriptRoot\install.mjs" @args
