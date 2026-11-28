# 备份脚本：每次修改源码前运行，把工程打包成 zip 并记录本次要做的操作。
#   用法: pwsh tools/backup.ps1 -Note "这一轮要做什么"
# 规则出处：用户要求「每次操作修改文件前都先备份一次源码，打包成 zip 并写文本记录」。
param(
    [Parameter(Mandatory = $true)][string]$Note,
    [string]$Root = (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))
)

$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupDir = Join-Path $Root '备份'
$logFile = Join-Path $Root '工程备份.md'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

if (-not (Test-Path $logFile)) {
    @(
        '# 工程备份记录'
        ''
        '> 作者:黑山大叔'
        '> 主页:https://space.bilibili.com/19428259'
        '> github:https://github.com/heiheids'
        ''
        '每次修改源码前自动追加一条记录，对应 zip 在 `备份/` 目录。'
        ''
        '| 时间 | 备份文件 | 即将进行的操作 |'
        '| --- | --- | --- |'
    ) | Set-Content -Path $logFile -Encoding utf8
}

# 只备份源码，排除依赖、产物、临时目录
$exclude = @(
    'node_modules', '.git', '备份', 'target',
    'data\edgeprofile*', 'data\shot*.png', 'data\*.log', 'data\*.pid',
    'logs', 'java\logs', 'data\mod_models'
)
$zipPath = Join-Path $backupDir "backup-$stamp.zip"

$files = Get-ChildItem -Path $Root -Recurse -File | Where-Object {
    $rel = $_.FullName.Substring($Root.Length).TrimStart('\')
    $skip = $false
    foreach ($e in $exclude) {
        if ($rel -like "$e\*" -or $rel -like $e) { $skip = $true; break }
    }
    -not $skip
}

if ($files.Count -gt 0) {
    Compress-Archive -Path $files.FullName -DestinationPath $zipPath -CompressionLevel Optimal
    $size = [math]::Round((Get-Item $zipPath).Length / 1KB)
    "已备份 $($files.Count) 个文件 -> 备份/backup-$stamp.zip ($size KB)"
} else {
    "没有可备份的文件（首次运行）"
    $zipPath = '（无）'
}

$note = $Note -replace '\|', '/'
Add-Content -Path $logFile -Encoding utf8 -Value "| $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') | $(Split-Path -Leaf $zipPath) | $note |"

