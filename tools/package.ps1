# 发布打包：把 exe 与运行所需的最小文件集复制到 发布/ 目录。
#   pwsh tools/package.ps1
param([string]$Root = (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)))

$ErrorActionPreference = 'Stop'
$out = Join-Path $Root '发布'
$exeName = 'MC纹理绘制器.exe'
$src = Join-Path $Root 'core\target\release\mobtex.exe'
if (-not (Test-Path $src)) { throw "未找到 $src，请先 cargo build --release" }

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Force -Path $out, (Join-Path $out 'data') | Out-Null

Copy-Item $src (Join-Path $out $exeName)
# 分发包用模板，绝不能带上本机的 minecraftRoot（含个人目录路径）
Copy-Item (Join-Path $Root 'config.example.json') (Join-Path $out 'config.json')
Copy-Item (Join-Path $Root '启动.bat') $out
Copy-Item (Join-Path $Root 'README.md') $out
Copy-Item (Join-Path $Root 'locales') $out -Recurse
Copy-Item (Join-Path $Root 'data\vanilla_models.json') (Join-Path $out 'data')
Copy-Item (Join-Path $Root 'data\classpath.txt') (Join-Path $out 'data')
Copy-Item (Join-Path $Root 'java') $out -Recurse

$exeSize = [math]::Round(((Get-Item (Join-Path $out $exeName)).Length / 1MB), 2)
$total = [math]::Round(((Get-ChildItem $out -Recurse -File | Measure-Object Length -Sum).Sum / 1MB), 2)
Write-Output "已打包到 发布/：$exeName $exeSize MB，合计 $total MB"
Get-ChildItem $out | Select-Object Mode, Name | Format-Table -AutoSize
