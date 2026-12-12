#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess)]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$taskName = 'AgentHub-ExternalMonitor'
$source = Join-Path $PSScriptRoot 'watch-windows.ps1'
$directory = Join-Path $env:LOCALAPPDATA 'AgentHub\ExternalMonitor'
$target = Join-Path $directory 'watch-windows.ps1'
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw '監視スクリプトがありません。' }
if (Test-Path -LiteralPath $directory) { throw '同名の保存先が存在します。上書きせず終了します。' }

# タスク名と実行ユーザーは固定し、既存のタスクや権限を変更しない。
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
foreach ($existing in $folder.GetTasks(1)) {
    if ($existing.Name -eq $taskName) { throw '同名のタスクが存在します。上書きせず終了します。' }
}
$definition = $service.NewTask(0)
$definition.RegistrationInfo.Description = 'Agent Hub の公開入口・本番API・DB・サービスをログオン中に5分ごとに確認'
$account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$definition.Principal.UserId = $account
$definition.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN
$definition.Principal.RunLevel = 0 # TASK_RUNLEVEL_LUA
$definition.Settings.Hidden = $true
$definition.Settings.DisallowStartIfOnBatteries = $false
$definition.Settings.StopIfGoingOnBatteries = $false
$definition.Settings.MultipleInstances = 2 # TASK_INSTANCES_IGNORE_NEW
$definition.Settings.ExecutionTimeLimit = 'PT2M'
$trigger = $definition.Triggers.Create(1) # TASK_TRIGGER_TIME
$trigger.StartBoundary = (Get-Date).AddMinutes(1).ToString('s')
$trigger.Repetition.Interval = 'PT5M'
$action = $definition.Actions.Create(0) # TASK_ACTION_EXEC
$action.Path = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$action.Arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + $target + '"'
$action.WorkingDirectory = $directory

if ($PSCmdlet.ShouldProcess($taskName, '現在のユーザー専用に監視スクリプトと5分間隔のタスクを新規作成')) {
    $null = New-Item -Path $directory -ItemType Directory -ErrorAction Stop
    [IO.File]::Copy($source, $target, $false)
    if ((Get-FileHash -LiteralPath $target).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
        throw 'コピーした監視スクリプトの内容が一致しません。登録を中止しました。'
    }
    # TASK_CREATE 専用。確認後に同名タスクが作られた場合も登録を拒否する。
    $null = $folder.RegisterTaskDefinition($taskName, $definition, 2, $account, $null, 3)
    Write-Output 'AgentHub-ExternalMonitor を登録しました。'
}
