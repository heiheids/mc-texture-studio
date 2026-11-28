@echo off
chcp 65001 >nul
rem MC纹理绘制器 —— 一键启动（单文件 exe，无需 Node/Python）
rem 作者:黑山大叔  https://space.bilibili.com/19428259  https://github.com/heiheids

setlocal
cd /d "%~dp0"

set "EXE=MC纹理绘制器.exe"
if not exist "%EXE%" set "EXE=core\target\release\mobtex.exe"

if not exist "%EXE%" (
    echo 未找到 mobtex.exe，正在编译...
    pushd core
    cargo build --release
    if errorlevel 1 (
        echo.
        echo 编译失败。请安装 Rust 工具链：https://rustup.rs
        pause
        exit /b 1
    )
    popd
    set "EXE=MC纹理绘制器.exe"
)

rem 端口取自 config.json，缺省 4317
set "PORT=4317"
for /f "delims=" %%p in ('powershell -NoProfile -Command "try{(Get-Content config.json -Raw | ConvertFrom-Json).port}catch{4317}"') do set "PORT=%%p"

echo 启动服务：http://127.0.0.1:%PORT%
echo 浏览器会自动打开；关闭本窗口即停止服务。
"%EXE%" serve %*

if errorlevel 1 (
    echo.
    echo 服务异常退出：端口 %PORT% 可能被占用，或 config.json 里的 minecraftRoot 不正确。
    pause
)
endlocal

