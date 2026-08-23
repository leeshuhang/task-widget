<#
.SYNOPSIS
  一键启动"任务引导悬浮窗"插件：
  · dataSource.mode = builtin  -> 先启动参考后端 server.mjs，再启动 Electron 悬浮窗
  · dataSource.mode = external -> 直接启动 Electron 悬浮窗（连接 config.json 指定的外部服务）
#>
param([switch]$NoWidget)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

# ---------- 1. 读取配置 ----------
$cfgPath = Join-Path $root 'config.json'
$cfg = Get-Content -Raw -Encoding UTF8 $cfgPath | ConvertFrom-Json
$mode = $cfg.dataSource.mode
$base = [uri]$cfg.dataSource.baseUrl
$port = if ($base.Port -gt 0) { $base.Port } else { 80 }
Write-Host "[start] 数据源模式: $mode -> $($cfg.dataSource.baseUrl)"

# ---------- 2. builtin 模式下确保参考后端在运行 ----------
if ($mode -eq 'builtin') {
  $health = "$($cfg.dataSource.baseUrl.TrimEnd('/'))/healthz"
  $running = $false
  try { Invoke-RestMethod -Uri $health -TimeoutSec 1 | Out-Null; $running = $true; Write-Host '[start] 服务已在运行，直接复用' } catch { }

  if (-not $running) {
    Write-Host "[start] 正在启动数据服务 (端口 $Port) ..."
    Start-Process -FilePath 'node' `
      -ArgumentList @('server.mjs', '--port', "$Port") `
      -WorkingDirectory $root -WindowStyle Minimized
    $ready = $false
    for ($i = 0; $i -lt 20; $i++) {
      Start-Sleep -Milliseconds 500
      try { Invoke-RestMethod -Uri $health -TimeoutSec 1 | Out-Null; $ready = $true; break } catch { }
    }
    if (-not $ready) { Write-Host '[start] 服务未能在预期时间内就绪'; exit 1 }
    Write-Host "[start] 服务已就绪: $health"
  }
}

if ($NoWidget) { return }

# ---------- 3. 启动 Electron 悬浮窗 ----------
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) {
  Write-Host '[start] 未找到 Electron 运行时，请先在 task-widget 目录执行:'
  Write-Host '        npm install --cache ..\.npm-cache'
  Write-Host '        node node_modules\electron\install.js'
  exit 1
}
Write-Host "[start] 启动悬浮窗窗口 ..."
Start-Process -FilePath $electron -ArgumentList @('widget.cjs') -WorkingDirectory $root | Out-Null

Write-Host ''
Write-Host '  完成！玻璃态任务悬浮窗已悬挂在桌面右上角（无边框、置顶、透明）。'
Write-Host ('  · 完成按钮  -> POST ' + $cfg.dataSource.paths.complete)
Write-Host ('  · 点击标题  -> POST ' + $cfg.dataSource.paths.switch)
Write-Host ('  · 实时推送  -> GET ' + $cfg.dataSource.paths.events)
