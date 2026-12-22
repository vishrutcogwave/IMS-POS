# Run locally in PowerShell after setting up the two Firebase files.
param(
    [ValidatePattern('\A/root/waiter-[0-9a-f]{32}\z')]
    [string]$RetryStage
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root '.local\waiter-apk'
$firebase = Join-Path $root '.local\waiter-firebase'
$android = Join-Path $firebase 'google-services.json'
$account = Join-Path $firebase 'waiter-service.json'
$package = Join-Path $release 'waiter-server.tar.gz'
$target = 'root@pos.hiremathwebstudio.in'
$stage = if ($RetryStage) { $RetryStage } else { '/root/waiter-' + [Guid]::NewGuid().ToString('N') }

foreach ($path in @($android,$account,$package)) {
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "File missing: $path" }
}
$app = Get-Content -Raw -LiteralPath $android | ConvertFrom-Json
$service = Get-Content -Raw -LiteralPath $account | ConvertFrom-Json
if ($service.type -ne 'service_account' -or !$service.private_key -or $service.project_id -ne $app.project_info.project_id) {
    throw 'Use two Firebase files from the same project.'
}
if (!($app.client | Where-Object { $_.client_info.android_client_info.package_name -ceq 'in.hiremathwebstudio.poswaiter' })) {
    throw 'Wrong Android package. Register in.hiremathwebstudio.poswaiter in Firebase.'
}
$hash = (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash
Write-Host "Private upload directory $stage"
$prepare = if ($RetryStage) {
    # Only reuse a private root-owned staging directory from an earlier run.
    "test -d '$stage' && test ! -L '$stage' && find '$stage' -maxdepth 0 -user root -perm 0700 -print | grep -Fxq '$stage'"
} else {
    "mkdir -m 0700 '$stage'"
}
& ssh.exe $target $prepare
if ($LASTEXITCODE -ne 0) { throw "Could not prepare the private staging directory $stage. Check SSH access and directory ownership." }
& scp.exe $package $android $account "$($target):$stage/"
if ($LASTEXITCODE -ne 0) { throw "Upload failed. Check $stage on the server." }
$deploy = "set -euo pipefail && cd $stage && echo '$hash  waiter-server.tar.gz' | sha256sum -c && tar -xzf waiter-server.tar.gz && bash ./deploy.sh"
& ssh.exe $target $deploy
if ($LASTEXITCODE -ne 0) { throw "Deployment stopped (SSH exit $LASTEXITCODE). See the server output above. Retry directory $stage" }
