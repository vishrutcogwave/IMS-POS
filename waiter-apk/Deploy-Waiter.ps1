# Run locally in PowerShell after setting up the two Firebase files.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root '.local\waiter-apk'
$firebase = Join-Path $root '.local\waiter-firebase'
$android = Join-Path $firebase 'google-services.json'
$account = Join-Path $firebase 'waiter-service.json'
$package = Join-Path $release 'waiter-server.tar.gz'
$target = 'root@pos.hiremathwebstudio.in'
$stage = '/root/waiter-' + [Guid]::NewGuid().ToString('N')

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
& ssh.exe $target "install -d -m 0700 $stage"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the private staging directory.' }
& scp.exe $package $android $account "$($target):$stage/"
if ($LASTEXITCODE -ne 0) { throw "Upload failed. Check $stage on the server." }
$deploy = "set -euo pipefail && cd $stage && echo '$hash  waiter-server.tar.gz' | sha256sum -c && tar -xzf waiter-server.tar.gz && bash ./deploy.sh"
& ssh.exe $target $deploy
if ($LASTEXITCODE -ne 0) { throw "Deployment did not finish. Check $stage and restaurant-pos.service on the server before retrying." }
