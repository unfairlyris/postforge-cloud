param(
 [Parameter(Mandatory=$true)][string]$Config,
 [string]$Database = "postforge-agent.sqlite3"
)
$ErrorActionPreference = "Stop"
$secret = Read-Host "Scoped PostForge agent token" -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $env:POSTFORGE_AGENT_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    python (Join-Path $PSScriptRoot "windows-agent.py") --config $Config --db $Database run
    if ($LASTEXITCODE -ne 0) { throw "Agent exited with code $LASTEXITCODE" }
} finally {
    Remove-Item Env:POSTFORGE_AGENT_TOKEN -ErrorAction SilentlyContinue
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
}
