<#
.SYNOPSIS
  Windows app capture adapter for wrap.

.EXAMPLE
  pwsh adapters/capture/windows.ps1 -Label before -Process MyApp -OutDir .wrap/cycle/media
  pwsh adapters/capture/windows.ps1 -Label after  -Process MyApp -OutDir .wrap/cycle/media -Appearance dark

.NOTES
  UNEXECUTED. Written against documented Win32/.NET behaviour and reviewed, but
  never run — the authoring environment is Linux. Treat the first run as a
  debugging session, not a capture.

  Needs an interactive desktop session. A service or SSH session without one
  captures black.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('before','after')][string]$Label,
  [Parameter(Mandatory)][string]$Process,
  [string]$OutDir = '.wrap/current/media',
  [ValidateSet('light','dark','')][string]$Appearance = '',
  [int]$Width = 1200,
  [int]$Height = 800,
  [switch]$FullScreen
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms

# ---------------------------------------------------------------------------
# DPI awareness MUST be set before anything measures or captures a window.
# Without it Windows lies to the process about coordinates and sizes on a
# scaled display: the capture comes back cropped or scaled, and a pair taken at
# two different scale factors diffs as entirely changed.
# ---------------------------------------------------------------------------
Add-Type -Namespace WrapNative -Name Dpi -MemberDefinition @'
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("shcore.dll")]  public static extern int  SetProcessDpiAwareness(int value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
# PER_MONITOR_AWARE_V2 = -4; fall back through the older APIs on older Windows.
try   { [void][WrapNative.Dpi]::SetProcessDpiAwarenessContext([IntPtr](-4)) }
catch { try { [void][WrapNative.Dpi]::SetProcessDpiAwareness(2) }
        catch { [void][WrapNative.Dpi]::SetProcessDPIAware() } }

Add-Type -Namespace WrapNative -Name Win -MemberDefinition @'
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int x, int y, int w, int h, bool repaint);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
'@

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

if ($Appearance) {
  # Affects newly drawn chrome. Apps that read the theme only at startup need a
  # restart, so set this BEFORE launching the app, not after.
  $useLight = if ($Appearance -eq 'dark') { 0 } else { 1 }
  $key = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  Set-ItemProperty -Path $key -Name AppsUseLightTheme   -Value $useLight -Type DWord
  Set-ItemProperty -Path $key -Name SystemUsesLightTheme -Value $useLight -Type DWord
  Start-Sleep -Seconds 2
}

$suffix = if ($Appearance) { "-$Appearance" } else { '' }
$file = Join-Path $OutDir "windows-$Label$suffix.png"

if ($FullScreen) {
  $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $gfx = [System.Drawing.Graphics]::FromImage($bmp)
  $gfx.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
}
else {
  $proc = Get-Process -Name $Process -ErrorAction SilentlyContinue |
          Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $proc) { Write-Error "no process named '$Process' with a visible main window"; exit 1 }
  $hwnd = $proc.MainWindowHandle

  if ([WrapNative.Win]::IsIconic($hwnd)) { [void][WrapNative.Win]::ShowWindow($hwnd, 9) }  # SW_RESTORE

  # Fix geometry, or the pair differs in size and the diff is all noise.
  [void][WrapNative.Win]::MoveWindow($hwnd, 100, 100, $Width, $Height, $true)
  [void][WrapNative.Win]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 800

  $r = New-Object WrapNative.Win+RECT
  [void][WrapNative.Win]::GetWindowRect($hwnd, [ref]$r)
  $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
  if ($w -le 0 -or $h -le 0) { Write-Error "window reported a zero-size rect"; exit 1 }

  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $gfx = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $gfx.GetHdc()
  try {
    # PW_RENDERFULLCONTENT (0x2) is required for WPF, UWP and WinUI windows:
    # without it PrintWindow returns a blank or partially drawn client area for
    # anything composited rather than GDI-drawn. It is ignored on older windows,
    # so pass it unconditionally.
    $ok = [WrapNative.Win]::PrintWindow($hwnd, $hdc, 0x2)
  } finally { $gfx.ReleaseHdc($hdc) }

  if (-not $ok) {
    # Occluded-window fallback: PrintWindow failed, so copy from the screen at
    # the window's rect. Only valid because the window was just raised.
    Write-Warning 'PrintWindow failed; falling back to CopyFromScreen (window must be unobscured)'
    $gfx.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size $w, $h))
  }
}

$bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
$gfx.Dispose(); $bmp.Dispose()

if ((Get-Item $file).Length -le 0) { Write-Error 'capture produced no data'; exit 1 }
Write-Host "  $Label  $Process$suffix  ->  $file" -ForegroundColor DarkGray
Write-Output $file
