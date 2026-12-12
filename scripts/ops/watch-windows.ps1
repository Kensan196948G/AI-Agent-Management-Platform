#Requires -Version 5.1
[CmdletBinding()]
param([switch]$CheckOnly)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Test-AgentHubRedirect {
    param([int]$Status, [string]$Location)
    [Uri]$uri = $null
    return ($Status -eq 302 -and [Uri]::TryCreate($Location, [UriKind]::Absolute, [ref]$uri) -and
        $uri.Scheme -eq 'https' -and $uri.Port -eq 443 -and -not $uri.UserInfo -and
        $uri.Host -eq 'winter-lake-f4c9.cloudflareaccess.com' -and
        $uri.AbsolutePath -ceq '/cdn-cgi/access/login/agenthub.mirai-dx-platform.com')
}

function Test-AgentHubEntrance {
    $response = $null
    try {
        $request = [Net.HttpWebRequest]::Create('https://agenthub.mirai-dx-platform.com/')
        $request.AllowAutoRedirect = $false
        $request.Timeout = 12000
        $request.ReadWriteTimeout = 12000
        $response = $request.GetResponse()
        return Test-AgentHubRedirect ([int]$response.StatusCode) $response.Headers['Location']
    } catch {
        return $false
    } finally {
        if ($null -ne $response) { $response.Dispose() }
    }
}

# 実行先、コマンドとも固定。リモートの本文やエラーは表示・保存しない。
function Get-AgentHubInternal {
    $remote = "curl -q -s --noproxy '*' --max-time 8 -w '\n%{http_code}\n' http://127.0.0.1:19850/api/health; echo __API__; systemctl --user is-active agenthub-prod-api; echo __TUNNEL__; systemctl --user is-active agenthub-prod-tunnel; echo __END__"
    $process = New-Object System.Diagnostics.Process
    try {
        $info = $process.StartInfo
        $info.FileName = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe'
        $info.Arguments = '-n -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o UpdateHostKeys=no -o ClearAllForwardings=yes -o ForwardAgent=no -o ConnectTimeout=8 -o ConnectionAttempts=1 kensan@192.168.0.186 "' + $remote + '"'
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $null = $process.Start()
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(30000)) {
            $process.Kill()
            return ''
        }
        if ($process.ExitCode -ne 0 -or -not $output.Wait(2000)) { return '' }
        return $output.Result
    } catch {
        return ''
    } finally {
        $process.Dispose()
    }
}

function ConvertTo-AgentHubChecks {
    param([bool]$Entrance, [string]$Internal)
    $checks = [ordered]@{ entrance = $Entrance; ssh = $false; health = $false; database = $false; api = $false; tunnel = $false }
    $parts = ($Internal -replace "\r", '') -csplit '(?m)^__(?:API|TUNNEL|END)__\n'
    if ($parts.Count -ne 4 -or $parts[3].Trim()) { return $checks }
    $checks.ssh = $true
    $checks.api = $parts[1].Trim() -ceq 'active'
    $checks.tunnel = $parts[2].Trim() -ceq 'active'
    if ($parts[0] -cmatch '(?s)\A(.*?)\n200\n\z') {
        try {
            $data = ConvertFrom-Json -InputObject $Matches[1] -ErrorAction Stop
            $checks.health = $data -is [pscustomobject] -and $data.mode -is [string] -and
                $data.mode -ceq 'production' -and $data.status -is [string] -and $data.status -ceq 'ok'
            $checks.database = $data.db -is [string] -and $data.db -ceq 'ok'
        } catch {
            $checks.health = $false
            $checks.database = $false
        }
    }
    return $checks
}

function Show-AgentHubNotice {
    param([bool]$Healthy, [string[]]$Failed)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $icon = New-Object System.Windows.Forms.NotifyIcon
    try {
        $text = if ($Healthy) { 'すべての稼働確認が正常に戻りました。' } else { '稼働確認に失敗しました。確認項目は ' + ($Failed -join '、') + ' です。' }
        $icon.Icon = if ($Healthy) { [Drawing.SystemIcons]::Information } else { [Drawing.SystemIcons]::Warning }
        $icon.Visible = $true
        $type = if ($Healthy) { 'Info' } else { 'Warning' }
        $icon.ShowBalloonTip(8000, 'Agent Hub 稼働監視', $text, $type)
        # モーダルは使わず、クリック不要で通知アイコンも撤去する。
        Start-Sleep -Seconds 9
    } finally {
        $icon.Dispose()
    }
}

function Save-AgentHubState {
    param([string]$Directory, [System.Collections.IDictionary]$Checks, [scriptblock]$Notify)
    $null = [IO.Directory]::CreateDirectory($Directory)
    $file = Join-Path $Directory 'state.json'
    $previous = $null
    if ([IO.File]::Exists($file)) {
        try {
            $old = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($file)) -ErrorAction Stop
            if ($old.ok -is [bool]) { $previous = $old.ok }
        } catch {
            # 欠損・破損は初回と同じ扱い。正常時に誤って復旧通知しない。
        }
    }
    $failed = @($Checks.Keys | Where-Object { -not $Checks[$_] })
    $healthy = $failed.Count -eq 0
    $state = [ordered]@{ checkedAt = [DateTime]::UtcNow.ToString('o'); ok = $healthy; checks = $Checks }
    $tmp = Join-Path $Directory ([IO.Path]::GetRandomFileName())
    [IO.File]::WriteAllText($tmp, (ConvertTo-Json -InputObject $state -Compress))
    if ([IO.File]::Exists($file)) {
        # Windows PowerShell 5.1 は文字列引数の $null を空文字にするため、明示的に null を渡す。
        [IO.File]::Replace($tmp, $file, [System.Management.Automation.Language.NullString]::Value)
    } else {
        [IO.File]::Move($tmp, $file)
    }
    if (($null -eq $previous -and -not $healthy) -or ($null -ne $previous -and $previous -ne $healthy)) {
        & $Notify $healthy $failed
    }
}

# テストは状態判定と通知境界を関数単位で呼び出す。
if ($MyInvocation.InvocationName -eq '.') { return }
try {
    $checks = ConvertTo-AgentHubChecks (Test-AgentHubEntrance) (Get-AgentHubInternal)
    if ($CheckOnly) {
        ConvertTo-Json -InputObject $checks -Compress
    } else {
        Save-AgentHubState (Join-Path $env:LOCALAPPDATA 'AgentHub\ExternalMonitor') $checks {
            param($ok, $failed)
            Show-AgentHubNotice $ok $failed
        }
    }
    if ($checks.Values -contains $false) { exit 1 }
    exit 0
} catch {
    if ($CheckOnly) { Write-Output 'monitor error' }
    exit 2
}
