# 本地构建脚本：一条命令产出可分发的压缩包（无需 GitHub Actions）
#   pwsh tools/build.ps1
param([string]$Root = (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)))

$ErrorActionPreference = 'Stop'
Push-Location $Root
try {
    Write-Output '==> 生成图标'
    node tools/make-icon.mjs

    Write-Output '==> 编译（release）'
    Push-Location core
    cargo build --release
    if ($LASTEXITCODE -ne 0) { throw 'cargo build 失败' }
    cargo test --release
    if ($LASTEXITCODE -ne 0) { throw 'cargo test 失败' }
    Pop-Location

    Write-Output '==> 打包'
    pwsh -NoProfile -File tools/package.ps1

    $zip = Join-Path $Root 'MC纹理绘制器-windows.zip'
    if (Test-Path $zip) { Remove-Item $zip -Force }
    Compress-Archive -Path '发布/*' -DestinationPath $zip -Force
    $size = [math]::Round(((Get-Item $zip).Length / 1MB), 2)
    Write-Output "==> 完成：$zip（$size MB）"
}
finally {
    Pop-Location
}
