param(
  [Parameter(Mandatory = $true)][ValidateSet('info','move','click','scroll','screenshot')][string]$Action,
  [int]$X = 0,
  [int]$Y = 0,
  [ValidateSet('left','right','middle')][string]$Button = 'left',
  [int]$Clicks = 1,
  [int]$Delta = 0,
  [string]$Out = ''
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class DshDesktopInput {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  public struct POINT { public int X; public int Y; }
  public const uint LEFTDOWN = 0x0002;
  public const uint LEFTUP = 0x0004;
  public const uint RIGHTDOWN = 0x0008;
  public const uint RIGHTUP = 0x0010;
  public const uint MIDDLEDOWN = 0x0020;
  public const uint MIDDLEUP = 0x0040;
  public const uint WHEEL = 0x0800;
}
'@

[DshDesktopInput]::SetProcessDPIAware() | Out-Null
$width = [DshDesktopInput]::GetSystemMetrics(0)
$height = [DshDesktopInput]::GetSystemMetrics(1)
$cursor = New-Object DshDesktopInput+POINT
[DshDesktopInput]::GetCursorPos([ref]$cursor) | Out-Null

if ($Action -eq 'click' -and ($X -lt 0 -or $X -ge $width -or $Y -lt 0 -or $Y -ge $height)) {
  throw "coordinates out of bounds: $X,$Y not in ${width}x${height}"
}

switch ($Action) {
  'info' {
    [pscustomobject]@{ ok = $true; width = $width; height = $height; cursorX = $cursor.X; cursorY = $cursor.Y } | ConvertTo-Json -Compress
  }
  'move' {
    [DshDesktopInput]::SetCursorPos($X, $Y) | Out-Null
    [pscustomobject]@{ ok = $true; action = 'move'; x = $X; y = $Y } | ConvertTo-Json -Compress
  }
  'click' {
    $down = if ($Button -eq 'right') { [DshDesktopInput]::RIGHTDOWN } elseif ($Button -eq 'middle') { [DshDesktopInput]::MIDDLEDOWN } else { [DshDesktopInput]::LEFTDOWN }
    $up = if ($Button -eq 'right') { [DshDesktopInput]::RIGHTUP } elseif ($Button -eq 'middle') { [DshDesktopInput]::MIDDLEUP } else { [DshDesktopInput]::LEFTUP }
    [DshDesktopInput]::SetCursorPos($X, $Y) | Out-Null
    $count = [Math]::Max(1, [Math]::Min(3, $Clicks))
    for ($i = 0; $i -lt $count; $i += 1) {
      [DshDesktopInput]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
      [DshDesktopInput]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 70
    }
    [pscustomobject]@{ ok = $true; action = 'click'; x = $X; y = $Y; button = $Button; clicks = $count } | ConvertTo-Json -Compress
  }
  'scroll' {
    [DshDesktopInput]::SetCursorPos($X, $Y) | Out-Null
    $amount = [Math]::Max(-1200, [Math]::Min(1200, $Delta))
    [DshDesktopInput]::mouse_event([DshDesktopInput]::WHEEL, 0, 0, $amount, [UIntPtr]::Zero)
    [pscustomobject]@{ ok = $true; action = 'scroll'; x = $X; y = $Y; delta = $amount } | ConvertTo-Json -Compress
  }
  'screenshot' {
    if ($Out -eq '') { throw 'screenshot requires Out path' }
    $dir = Split-Path -Parent $Out
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $bitmap = New-Object System.Drawing.Bitmap($width, $height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CopyFromScreen(0, 0, 0, 0, $bitmap.Size)
      $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
    [pscustomobject]@{ ok = $true; action = 'screenshot'; path = $Out; width = $width; height = $height } | ConvertTo-Json -Compress
  }
}
