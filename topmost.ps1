<#
.SYNOPSIS
  把指定标题的窗口置顶(TopMost)并可移动到屏幕右上角，实现"桌面悬挂"效果。
.EXAMPLE
  .\topmost.ps1                          # 按 -Keyword 默认值查找并置顶+移到右上角
  .\topmost.ps1 -Keyword "任务引导" -NoMove   # 仅置顶不移动
  .\topmost.ps1 -Unpin                   # 取消置顶
#>
param(
  [string]$Keyword = "任务引导悬浮窗",
  [switch]$NoMove,
  [switch]$Unpin,
  [int]$MarginX = 16,
  [int]$MarginY = 16
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms | Out-Null

if (-not ('Win32Top' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Win32Top {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@ -ErrorAction SilentlyContinue
}
# 让本进程 DPI 感知，保证 Screen/GetWindowRect/SetWindowPos 都使用同一物理像素坐标系
[void][Win32Top]::SetProcessDPIAware()

$found = New-Object System.Collections.ArrayList
$cb = [Win32Top+EnumProc]{
  param($hWnd, $lp)
  if ([Win32Top]::IsWindowVisible($hWnd)) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][Win32Top]::GetWindowText($hWnd, $sb, 256)
    $title = $sb.ToString()
    if ($title -and $title.Contains($Keyword)) {
      $procPid = [uint32]0
      [void][Win32Top]::GetWindowThreadProcessId($hWnd, [ref]$procPid)
      try { $pname = (Get-Process -Id $procPid -ErrorAction Stop).ProcessName } catch { $pname = '' }
      # 只认浏览器 app 窗口或任意标题匹配的可见窗口
      [void]$found.Add([pscustomobject]@{ Hwnd = $hWnd; Title = $title; Proc = $pname })
    }
  }
  return $true
}
[void][Win32Top]::EnumWindows($cb, [IntPtr]::Zero)

# 优先选浏览器(msedge/chrome)窗口，其次任一匹配
$win = $found | Where-Object { $_.Proc -match 'msedge|chrome|firefox' } | Select-Object -First 1
if (-not $win) { $win = $found | Select-Object -First 1 }
if (-not $win) { Write-Host "未找到标题包含 [$Keyword] 的窗口"; exit 1 }

# HWND_TOPMOST(-1) / HWND_NOTOPMOST(-2)；SWP_NOMOVE=0x2 SWP_NOSIZE=0x1
$after = [IntPtr](-2); $flags = 0x3
if (-not $Unpin) { $after = [IntPtr](-1) }
[void][Win32Top]::SetWindowPos($win.Hwnd, $after, 0, 0, 0, 0, $flags)

if ($NoMove -or $Unpin) {
  Write-Host ("[{0}] 已{1}: {2}" -f $win.Proc, ($(if ($Unpin) {'取消置顶'} else {'置顶'})), $win.Title)
  exit 0
}

# 移动到主屏工作区右上角
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$r = New-Object Win32Top+RECT
[void][Win32Top]::GetWindowRect($win.Hwnd, [ref]$r)
$w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
$x = $wa.Right - $w - $MarginX
$y = $wa.Top + $MarginY
# SWP_NOSIZE=0x1 保持窗口尺寸，仅移动并保持 TOPMOST
[void][Win32Top]::SetWindowPos($win.Hwnd, [IntPtr](-1), $x, $y, $w, $h, 0x1)
Write-Host ("[{0}] 已置顶并移至右上角 ({1},{2}): {3}" -f $win.Proc, $x, $y, $win.Title)
