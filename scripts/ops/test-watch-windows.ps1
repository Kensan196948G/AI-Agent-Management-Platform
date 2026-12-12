#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'watch-windows.ps1')

function Assert-AgentHubTest {
    param([bool]$Condition, [string]$Name)
    if (-not $Condition) { throw "監視テスト失敗 $Name" }
}

$location = 'https://winter-lake-f4c9.cloudflareaccess.com/cdn-cgi/access/login/agenthub.mirai-dx-platform.com'
Assert-AgentHubTest (Test-AgentHubRedirect 302 ($location + '?test=1')) '公開入口'
Assert-AgentHubTest (-not (Test-AgentHubRedirect 200 $location)) 'ステータス違い'
Assert-AgentHubTest (-not (Test-AgentHubRedirect 302 ($location -replace '^https:', 'http:'))) 'HTTPS限定'
Assert-AgentHubTest (-not (Test-AgentHubRedirect 302 ($location -replace 'winter-lake-f4c9', 'other'))) '別テナント'
Assert-AgentHubTest (-not (Test-AgentHubRedirect 302 ($location + '.invalid'))) '対象アプリ違い'

$healthyBody = '{"status":"ok","mode":"production","db":"ok"}' + "`n200`n__API__`nactive`n__TUNNEL__`nactive`n__END__`n"
$healthy = ConvertTo-AgentHubChecks $true $healthyBody
Assert-AgentHubTest ($healthy.Values -notcontains $false) '正常'
$databaseFailure = ConvertTo-AgentHubChecks $true ($healthyBody.Replace('"db":"ok"', '"db":"error"'))
Assert-AgentHubTest ($databaseFailure.health -and -not $databaseFailure.database) 'DB異常'
$notProduction = ConvertTo-AgentHubChecks $true ($healthyBody.Replace('production', 'demo'))
Assert-AgentHubTest (-not $notProduction.health) 'モード違い'
$badStatus = ConvertTo-AgentHubChecks $true ($healthyBody.Replace('200', '503'))
Assert-AgentHubTest (-not $badStatus.health) 'HTTP失敗'
$badBody = ConvertTo-AgentHubChecks $true ($healthyBody.Replace('{', ''))
Assert-AgentHubTest (-not $badBody.health -and $badBody.ssh) '不正な本文'
$apiFailure = ConvertTo-AgentHubChecks $true ($healthyBody.Replace("__API__`nactive", "__API__`ninactive"))
Assert-AgentHubTest (-not $apiFailure.api -and $apiFailure.tunnel) 'API単独停止'
$tunnelFailure = ConvertTo-AgentHubChecks $true ($healthyBody.Replace("__TUNNEL__`nactive", "__TUNNEL__`nfailed"))
Assert-AgentHubTest ($tunnelFailure.api -and -not $tunnelFailure.tunnel) 'Tunnel単独停止'
$unreachable = ConvertTo-AgentHubChecks $true ''
Assert-AgentHubTest (-not $unreachable.ssh -and -not $unreachable.health -and $unreachable.entrance) 'SSH到達不能'

# 監視先へ接続しない。通知の代わりにテスト内の真偽値だけを数える。
$notices = New-Object 'System.Collections.Generic.List[bool]'
$record = { param($ok, $failed) $notices.Add($ok) }
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$directory = Join-Path $tempRoot ('AgentHub-Test-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $directory -ErrorAction Stop
try {
    Save-AgentHubState $directory $healthy $record
    Assert-AgentHubTest ($notices.Count -eq 0) '初回正常'
    Save-AgentHubState $directory $apiFailure $record
    Save-AgentHubState $directory $apiFailure $record
    Save-AgentHubState $directory $tunnelFailure $record
    Assert-AgentHubTest ($notices.Count -eq 1 -and -not $notices[0]) '障害継続中の通知抑止'
    Save-AgentHubState $directory $healthy $record
    Save-AgentHubState $directory $healthy $record
    Assert-AgentHubTest ($notices.Count -eq 2 -and $notices[1]) '復旧時のみ通知'
    $state = Join-Path $directory 'state.json'
    $last = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($state))
    Assert-AgentHubTest ($last.ok -and $last.checks.api -and $last.checks.tunnel) '直近の正常状態'
    Assert-AgentHubTest (@(Get-ChildItem -LiteralPath $directory -Force).Count -eq 1) '状態ファイルのみ'
    [IO.File]::WriteAllText($state, '{')
    Save-AgentHubState $directory $unreachable $record
    Assert-AgentHubTest ($notices.Count -eq 3 -and -not $notices[2]) '前回状態の破損時も障害を通知'
} finally {
    # このテストが新規作成した一時フォルダ内のファイルだけを片付ける。
    foreach ($file in [IO.Directory]::GetFiles($directory)) { [IO.File]::Delete($file) }
    [IO.Directory]::Delete($directory)
}
Write-Output '監視テスト成功。実接続、実通知、タスク登録なし。'
