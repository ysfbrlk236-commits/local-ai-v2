import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, IS_WINDOWS } from "../config.js";

/**
 * Masaüstü pet'i (Windows).
 *
 * Yerel npm modülü yasak olduğu için pet, Windows'ta hazır gelen
 * PowerShell + WinForms ile çizilir: kenarlıksız, hep üstte duran, arka
 * planı şeffaf bir pencere animasyonlu GIF'i oynatır. Tıklanınca model
 * menüsü, model seçilince sohbet balonu açılır. Sohbet bu sunucunun
 * /api/chat ucuna gider; port ve oturum token'ı ortam değişkeniyle verilir,
 * diske yazılmaz.
 *
 * Betik bilerek yalnızca ASCII içerir (windows.ts ile aynı sebep);
 * Türkçe metinler \u kaçışlarıyla yazılır ve U() ile çözülür.
 */

export const PET_UNSUPPORTED = "Masaüstü pet'i şimdilik yalnızca Windows'ta çalışır.";

export const PET_PS1 = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, System.Net.Http
[System.Windows.Forms.Application]::EnableVisualStyles()

function U([string]$s) { return [regex]::Unescape($s) }
function Clamp([double]$v, [double]$lo, [double]$hi) { return [Math]::Max($lo, [Math]::Min($hi, $v)) }

$Port      = $env:STUDIO_PET_PORT
$Token     = $env:STUDIO_PET_TOKEN
$Dir       = $env:STUDIO_PET_DIR
$ParentPid = [int]$env:STUDIO_PET_PARENT
$Base      = "http://127.0.0.1:$Port"

$Key   = [System.Drawing.Color]::FromArgb(255, 255, 0, 255)
$Ink   = [System.Drawing.Color]::FromArgb(255, 58, 42, 64)
$Paper = [System.Drawing.Color]::White
$TAB   = [string][char]9
$LF    = [string][char]10
$CRLF  = [string][char]13 + [string][char]10

# --- Ayarlar ------------------------------------------------------------------
$cfg = [IO.File]::ReadAllText((Join-Path $Dir 'config.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json
$PetName = [string]$cfg.name
if (-not $PetName) { $PetName = 'Pet' }
$Scale = Clamp ([double]$cfg.scale) 0.25 4
$FacingRight = ([string]$cfg.facing -ne 'left')
$Movement = [string]$cfg.movement
if (@('none', 'horizontal', 'free') -notcontains $Movement) { $Movement = 'horizontal' }
# 8 yonde serbest gezen pet yere dusmez; yercekimi yalnizca yatay/sabit modda.
$Gravity = ([bool]$cfg.gravity) -and ($Movement -ne 'free')
$Speed = [int](Clamp ([double]$cfg.speed) 1 12)
$FleeOn = [bool]$cfg.flee
$SleepOn = [bool]$cfg.sleep
$IdleMs = [int](Clamp ([double]$cfg.sleepAfterSec) 10 3600) * 1000

# --- Animasyonlar: kareler bir kez okunur, ayna kopyalari hazirlanir ---------
function Load-Anim([string]$file) {
  $bytes = [IO.File]::ReadAllBytes($file)
  $ms = New-Object IO.MemoryStream(,$bytes)
  $img = [System.Drawing.Image]::FromStream($ms)
  $dim = New-Object System.Drawing.Imaging.FrameDimension($img.FrameDimensionsList[0])
  $count = $img.GetFrameCount($dim)
  $delays = $null
  try { $delays = $img.GetPropertyItem(0x5100).Value } catch {}
  $frames = New-Object System.Collections.ArrayList
  $mirror = New-Object System.Collections.ArrayList
  $times = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt $count; $i++) {
    [void]$img.SelectActiveFrame($dim, $i)
    $bmp = New-Object System.Drawing.Bitmap($img.Width, $img.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.DrawImage($img, 0, 0, $img.Width, $img.Height)
    $g.Dispose()
    $flip = [System.Drawing.Bitmap]$bmp.Clone()
    $flip.RotateFlip([System.Drawing.RotateFlipType]::RotateNoneFlipX)
    $d = 10
    if ($delays -and $delays.Length -ge ($i * 4 + 4)) { $d = [BitConverter]::ToInt32($delays, $i * 4) }
    if ($d -lt 2) { $d = 10 }
    if ($count -le 1) { $d = 150 }
    [void]$frames.Add($bmp); [void]$mirror.Add($flip); [void]$times.Add($d * 10)
  }
  $iw = $img.Width; $ih = $img.Height
  $img.Dispose(); $ms.Dispose()
  return @{ frames = $frames; mirror = $mirror; times = $times; w = $iw; h = $ih }
}

$Anims = @{}
$Labels = @{}
$Customs = New-Object System.Collections.ArrayList
foreach ($a in @($cfg.animations)) {
  $k = [string]$a.key
  $path = Join-Path $Dir ([string]$a.file)
  if (-not (Test-Path $path)) { continue }
  try { $Anims[$k] = Load-Anim $path } catch { continue }
  $Labels[$k] = [string]$a.label
  if ([string]$a.kind -eq 'custom') {
    $loops = [int]$a.loops
    if ($loops -lt 1) { $loops = 1 }
    [void]$Customs.Add(@{ key = $k; trigger = [string]$a.trigger; loops = $loops })
  }
}
if ($Anims.Count -eq 0) { exit 2 }
if (-not $Anims.ContainsKey('idle')) {
  $first = @($Anims.Keys)[0]
  $Anims['idle'] = $Anims[$first]
}
$Fallback = @{
  walk = @('idle'); flee = @('walk', 'idle'); talk = @('idle'); sleep = @('idle')
  drag = @('idle'); fall = @('drag', 'idle')
}

$baseAnim = $Anims['idle']
$W = [int](Clamp ([Math]::Round($baseAnim.w * $Scale)) 16 1024)
$H = [int](Clamp ([Math]::Round($baseAnim.h * $Scale)) 16 1024)

function Api-Get([string]$path) {
  return Invoke-RestMethod -Uri ($Base + $path) -Headers @{ Authorization = "Bearer $Token" } -TimeoutSec 60
}

# --- Pet penceresi ----------------------------------------------------------
$pet = New-Object System.Windows.Forms.Form
$pet.Text = $PetName
$pet.FormBorderStyle = 'None'
$pet.ShowInTaskbar = $false
$pet.TopMost = $true
$pet.StartPosition = 'Manual'
$pet.BackColor = $Key
$pet.TransparencyKey = $Key
$pet.ClientSize = New-Object System.Drawing.Size($W, $H)

$canvas = New-Object System.Drawing.Bitmap($W, $H)
$box = New-Object System.Windows.Forms.PictureBox
$box.Dock = 'Fill'
$box.BackColor = $Key
$box.SizeMode = 'Normal'
$box.Image = $canvas
$box.Cursor = [System.Windows.Forms.Cursors]::Hand
$pet.Controls.Add($box)

# Konum: son kapanistaki yer hatirlanir.
$posFile = Join-Path $Dir 'position.txt'
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$startX = $area.Right - $W - 40
$startY = $area.Bottom - $H
try {
  $saved = ([IO.File]::ReadAllText($posFile)).Split(',')
  $startX = [int](Clamp ([int]$saved[0]) $vs.Left ($vs.Right - $W))
  $startY = [int](Clamp ([int]$saved[1]) $vs.Top ($vs.Bottom - $H))
} catch {}
$pet.Location = New-Object System.Drawing.Point($startX, $startY)

# --- Kare oynatici --------------------------------------------------------
$script:wantKey = ''
$script:anim = $null
$script:frame = 0
$script:frameLeft = 0
$script:loopsLeft = -1
$script:flip = $false

function Resolve-Anim([string]$k) {
  $list = @($k)
  if ($Fallback.ContainsKey($k)) { $list += $Fallback[$k] }
  $list += 'idle'
  foreach ($c in $list) { if ($Anims.ContainsKey($c)) { return $Anims[$c] } }
  return $Anims['idle']
}

function Render {
  $a = $script:anim
  if (-not $a) { return }
  $f = if ($script:flip) { $a.mirror[$script:frame] } else { $a.frames[$script:frame] }
  $g = [System.Drawing.Graphics]::FromImage($canvas)
  $g.Clear($Key)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  $s = [Math]::Min($W / $a.w, $H / $a.h)
  $dw = [int]($a.w * $s); $dh = [int]($a.h * $s)
  $g.DrawImage($f, [int](($W - $dw) / 2), [int]($H - $dh), $dw, $dh)
  $g.Dispose()
  $box.Invalidate()
}

function Play([string]$k, [int]$loops) {
  $script:wantKey = $k
  $script:anim = Resolve-Anim $k
  $script:frame = 0
  $script:frameLeft = [int]$script:anim.times[0]
  $script:loopsLeft = if ($loops -gt 0) { $loops } else { -1 }
  Render
}

$script:lastTick = [DateTime]::Now
$animTimer = New-Object System.Windows.Forms.Timer
$animTimer.Interval = 20
$animTimer.Add_Tick({
  $now = [DateTime]::Now
  $dt = ($now - $script:lastTick).TotalMilliseconds
  $script:lastTick = $now
  $a = $script:anim
  if (-not $a) { return }
  if ($a.frames.Count -le 1 -and $script:loopsLeft -le 0) { return }
  $script:frameLeft -= $dt
  $changed = $false
  while ($script:frameLeft -le 0) {
    $script:frame++
    if ($script:frame -ge $a.frames.Count) {
      $script:frame = 0
      if ($script:loopsLeft -gt 0) {
        $script:loopsLeft--
        if ($script:loopsLeft -eq 0) { End-Custom; return }
      }
    }
    $script:frameLeft += [int]$a.times[$script:frame]
    $changed = $true
  }
  if ($changed) { Render }
})

# --- Davranis ---------------------------------------------------------------
$rand = New-Object System.Random
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:mode = 'pause'
$script:modeUntil = [DateTime]::Now.AddSeconds(2)
$script:mx = -1
$script:my = 0
$script:vy = 0.0
$script:custom = $null
$script:down = $false
$script:dragged = $false
$script:busy = $false
$script:lastActivity = [DateTime]::Now
$script:downAt = [System.Drawing.Point]::Empty
$script:formAt = [System.Drawing.Point]::Empty

function Set-Mode([string]$m, [double]$minSec, [double]$maxSec) {
  $script:mode = $m
  $sec = $minSec + $rand.NextDouble() * ($maxSec - $minSec)
  $script:modeUntil = [DateTime]::Now.AddSeconds($sec)
}

function Mode-Anim {
  if ($script:down -and $script:dragged) { return 'drag' }
  if ($script:mode -eq 'fall') { return 'fall' }
  if ($script:busy) { return 'talk' }
  switch ($script:mode) {
    'walk' { return 'walk' }
    'flee' { return 'flee' }
    'sleep' { return 'sleep' }
  }
  return 'idle'
}

function Sync-Anim {
  if ($script:custom) { return }
  $k = Mode-Anim
  if ($k -ne $script:wantKey) { Play $k 0 }
}

function Start-Custom([string]$k, [int]$loops) {
  if (-not $Anims.ContainsKey($k)) { return }
  $script:custom = $k
  Set-Mode 'pause' 60 60
  Play $k ([Math]::Max(1, $loops))
}

function End-Custom {
  $script:custom = $null
  Set-Mode 'pause' 1 3
  Play (Mode-Anim) 0
}

function Wake {
  $script:lastActivity = [DateTime]::Now
  if (@('sleep', 'walk', 'flee') -contains $script:mode) { Set-Mode 'pause' 3 3 }
  Sync-Anim
}

function Face([double]$dx) {
  if ($dx -gt 0) { $script:flip = -not $FacingRight }
  elseif ($dx -lt 0) { $script:flip = $FacingRight }
}

function Next-Wander {
  if ($Movement -eq 'none') { Set-Mode 'pause' 3 8; return }
  if ($Movement -eq 'horizontal') {
    if ($rand.Next(0, 3) -eq 0 -or $script:mx -eq 0) { $script:mx = if ($rand.Next(0, 2) -eq 0) { -1 } else { 1 } }
    $script:my = 0
  } else {
    do { $script:mx = $rand.Next(-1, 2); $script:my = $rand.Next(-1, 2) } while ($script:mx -eq 0 -and $script:my -eq 0)
  }
  Set-Mode 'walk' 3 8
}

function After-Pause {
  $random = @($Customs | Where-Object { $_.trigger -eq 'random' })
  if ($random.Count -gt 0 -and $rand.Next(0, 4) -eq 0) {
    $c = $random[$rand.Next(0, $random.Count)]
    Start-Custom $c.key $c.loops
    return
  }
  Next-Wander
}

function Move-Pet([double]$dx, [double]$dy) {
  $wa = [System.Windows.Forms.Screen]::FromControl($pet).WorkingArea
  $x = $pet.Left + [int]$dx
  $y = $pet.Top + [int]$dy
  if ($x -le $wa.Left) { $x = $wa.Left; $script:mx = 1 }
  if ($x + $W -ge $wa.Right) { $x = $wa.Right - $W; $script:mx = -1 }
  if ($y -lt $wa.Top) { $y = $wa.Top; if ($Movement -eq 'free') { $script:my = 1 } }
  if ($y + $H -gt $wa.Bottom) { $y = $wa.Bottom - $H; if ($Movement -eq 'free') { $script:my = -1 } }
  if ($Movement -eq 'free' -and $y -eq $wa.Top) { $script:my = [Math]::Abs($script:my) }
  if ($Movement -eq 'free' -and $y + $H -eq $wa.Bottom) { $script:my = -[Math]::Abs($script:my) }
  Face $dx
  $pet.Location = New-Object System.Drawing.Point($x, $y)
}

$motion = New-Object System.Windows.Forms.Timer
$motion.Interval = 40
$motion.Add_Tick({
  try {
    if ($script:down) { return }
    $wa = [System.Windows.Forms.Screen]::FromControl($pet).WorkingArea
    $floor = $wa.Bottom - $H
    $now = [DateTime]::Now

    # Yercekimi: yerde degilse duser.
    if ($Gravity -and $pet.Top -lt $floor) {
      $script:vy = [Math]::Min(40, $script:vy + 1.6)
      $ny = $pet.Top + [int][Math]::Ceiling($script:vy)
      if ($ny -ge $floor) { $ny = $floor; $script:vy = 0; $script:mode = 'pause'; $script:modeUntil = $now.AddSeconds(1) }
      elseif ($script:mode -ne 'fall' -and -not $script:custom) { $script:mode = 'fall' }
      $pet.Top = $ny
      if ($bubble.Visible) { Place-Bubble }
      Sync-Anim
      return
    }
    if ($script:mode -eq 'fall') { Set-Mode 'pause' 1 2 }

    $held = $script:busy -or $bubble.Visible -or $menu.Visible
    if ($held) {
      $script:lastActivity = $now
      if (@('walk', 'flee') -contains $script:mode) { Set-Mode 'pause' 2 4 }
      Sync-Anim
      return
    }

    # Kacma: imlec yaklasinca uzaklasir.
    if ($FleeOn -and -not $script:custom) {
      $m = [System.Windows.Forms.Control]::MousePosition
      $cx = $pet.Left + $W / 2; $cy = $pet.Top + $H / 2
      $dx = $cx - $m.X; $dy = $cy - $m.Y
      $dist = [Math]::Sqrt($dx * $dx + $dy * $dy)
      $radius = [Math]::Max(80, [Math]::Max($W, $H) * 0.75)
      if ($dist -lt $radius) {
        if ($script:mode -ne 'flee') { $script:lastActivity = $now }
        $script:mode = 'flee'
        $script:modeUntil = $now.AddSeconds(1.2)
        $script:mx = if ($dx -ge 0) { 1 } else { -1 }
        $script:my = if ($Movement -eq 'free' -and $dist -gt 0) { $dy / $dist } else { 0 }
      }
    }

    if ($script:custom) { return }

    if ($SleepOn -and @('sleep', 'flee') -notcontains $script:mode -and ($now - $script:lastActivity).TotalMilliseconds -gt $IdleMs) {
      Set-Mode 'sleep' 40 90
    } elseif ($now -ge $script:modeUntil) {
      switch ($script:mode) {
        'sleep' { $script:lastActivity = $now; Next-Wander }
        'walk'  { Set-Mode 'pause' 2 6 }
        'flee'  { Set-Mode 'pause' 1 3 }
        default { After-Pause }
      }
    }

    if ($script:mode -eq 'walk') {
      Move-Pet ($script:mx * $Speed) ($script:my * $Speed)
    } elseif ($script:mode -eq 'flee') {
      $fy = if ($Movement -eq 'free') { $script:my * $Speed * 2.5 } else { 0 }
      Move-Pet ($script:mx * $Speed * 2.5) $fy
    }
    Sync-Anim
  } catch {}
})

# Uygulama kapanirsa pet de kapanir; arkada sahipsiz kalmaz.
$parentTimer = New-Object System.Windows.Forms.Timer
$parentTimer.Interval = 3000
$parentTimer.Add_Tick({
  if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { $pet.Close() }
})

# --- Bulut seklinde sohbet balonu ------------------------------------------
$BW = 400
$BH = 300
$CloudParts = @(
  @(40, 40, 320, 170), @(15, 70, 130, 120), @(255, 70, 130, 120),
  @(70, 12, 130, 100), @(160, 4, 120, 96), @(240, 20, 120, 96),
  @(50, 140, 140, 95), @(160, 150, 120, 85), @(230, 140, 130, 92)
)
$script:tailX = [int]($BW / 2)
$script:tailUp = $false

function Cloud-Path([int]$inset) {
  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $gp.FillMode = [System.Drawing.Drawing2D.FillMode]::Winding
  $t = $script:tailX
  $parts = @($CloudParts) + @(
    @(($t - 18), 236, 36, 26), @(($t - 11), 265, 22, 16), @(($t - 6), 284, 12, 10)
  )
  foreach ($r in $parts) {
    $y = if ($script:tailUp) { $BH - $r[1] - $r[3] } else { $r[1] }
    $gp.AddEllipse(($r[0] + $inset), ($y + $inset), ($r[2] - 2 * $inset), ($r[3] - 2 * $inset))
  }
  return $gp
}

$bubble = New-Object System.Windows.Forms.Form
$bubble.FormBorderStyle = 'None'
$bubble.ShowInTaskbar = $false
$bubble.TopMost = $true
$bubble.StartPosition = 'Manual'
$bubble.BackColor = $Paper
$bubble.KeyPreview = $true
$bubble.ClientSize = New-Object System.Drawing.Size($BW, $BH)
$bubble.Region = New-Object System.Drawing.Region((Cloud-Path 0))
$inkBrush = New-Object System.Drawing.SolidBrush($Ink)
$paperBrush = New-Object System.Drawing.SolidBrush($Paper)
$bubble.Add_Paint({ param($s, $e)
  $g = $e.Graphics
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $outer = Cloud-Path 0
  $inner = Cloud-Path 3
  $g.FillPath($inkBrush, $outer)
  $g.FillPath($paperBrush, $inner)
  $outer.Dispose(); $inner.Dispose()
})

$font = New-Object System.Drawing.Font('Segoe UI', 10)
$title = New-Object System.Windows.Forms.Label
$title.Size = New-Object System.Drawing.Size(210, 22)
$title.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
$title.ForeColor = $Ink
$title.BackColor = $Paper
$title.AutoEllipsis = $true

$closeBtn = New-Object System.Windows.Forms.Button
$closeBtn.Text = 'x'
$closeBtn.Size = New-Object System.Drawing.Size(28, 24)
$closeBtn.FlatStyle = 'Flat'
$closeBtn.FlatAppearance.BorderSize = 0
$closeBtn.BackColor = $Paper
$closeBtn.ForeColor = $Ink

$log = New-Object System.Windows.Forms.TextBox
$log.Multiline = $true
$log.ReadOnly = $true
$log.ScrollBars = 'Vertical'
$log.Size = New-Object System.Drawing.Size(256, 108)
$log.Font = $font
$log.BorderStyle = 'None'
$log.BackColor = $Paper
$log.ForeColor = $Ink

$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.Size = New-Object System.Drawing.Size(182, 24)
$inputBox.Font = $font

$send = New-Object System.Windows.Forms.Button
$send.Text = (U 'G\u00f6nder')
$send.Size = New-Object System.Drawing.Size(60, 28)
$send.FlatStyle = 'Flat'
$send.BackColor = [System.Drawing.Color]::FromArgb(255, 255, 226, 140)
$send.ForeColor = $Ink

$bubble.Controls.AddRange(@($title, $closeBtn, $log, $inputBox, $send))
$bubble.AcceptButton = $send

function Layout-Bubble {
  # Kuyruk ustteyse bulut asagi kayar; kontroller de onunla iner.
  $off = if ($script:tailUp) { 61 } else { 0 }
  $title.Location = New-Object System.Drawing.Point(80, (42 + $off))
  $closeBtn.Location = New-Object System.Drawing.Point(296, (40 + $off))
  $log.Location = New-Object System.Drawing.Point(72, (68 + $off))
  $inputBox.Location = New-Object System.Drawing.Point(84, (186 + $off))
  $send.Location = New-Object System.Drawing.Point(270, (184 + $off))
}
Layout-Bubble

function Append([string]$text) {
  $log.AppendText(($text -replace "\r?\n", $CRLF))
}

function Place-Bubble {
  $wa = [System.Windows.Forms.Screen]::FromControl($pet).WorkingArea
  $pc = [int]($pet.Left + $W / 2)
  $x = [int]($pc - $BW / 2)
  if ($x -lt $wa.Left) { $x = $wa.Left }
  if ($x + $BW -gt $wa.Right) { $x = $wa.Right - $BW }
  $up = $false
  $y = $pet.Top - $BH + 25
  if ($y -lt $wa.Top) {
    # Ustte yer yoksa petin altina gecer, kuyruk yukari bakar.
    $up = $true
    $y = $pet.Bottom - 25
    if ($y + $BH -gt $wa.Bottom) { $y = $wa.Bottom - $BH }
  }
  $tail = $pc - $x
  if ($tail -lt 60) { $tail = 60 }
  if ($tail -gt ($BW - 60)) { $tail = $BW - 60 }
  if ($tail -ne $script:tailX -or $up -ne $script:tailUp) {
    $script:tailX = $tail
    $script:tailUp = $up
    $old = $bubble.Region
    $bubble.Region = New-Object System.Drawing.Region((Cloud-Path 0))
    if ($old) { $old.Dispose() }
    Layout-Bubble
    $bubble.Invalidate()
  }
  $bubble.Location = New-Object System.Drawing.Point($x, $y)
}

# --- Fare: surukle ya da tikla ----------------------------------------------
$box.Add_MouseDown({ param($s, $e)
  if ($e.Button -eq 'Left') {
    $script:down = $true
    $script:dragged = $false
    $script:downAt = [System.Windows.Forms.Control]::MousePosition
    $script:formAt = $pet.Location
  }
})
$box.Add_MouseMove({ param($s, $e)
  if (-not $script:down) { return }
  $p = [System.Windows.Forms.Control]::MousePosition
  $dx = $p.X - $script:downAt.X
  $dy = $p.Y - $script:downAt.Y
  if (-not $script:dragged -and [Math]::Abs($dx) + [Math]::Abs($dy) -gt 5) {
    $script:dragged = $true
    $script:custom = $null
    Sync-Anim
  }
  if ($script:dragged) {
    $pet.Location = New-Object System.Drawing.Point(($script:formAt.X + $dx), ($script:formAt.Y + $dy))
    if ($bubble.Visible) { Place-Bubble }
  }
})
$box.Add_MouseUp({ param($s, $e)
  try {
    if ($e.Button -eq 'Left' -and $script:down) {
      $script:down = $false
      $script:vy = 0
      $wasDrag = $script:dragged
      $script:dragged = $false
      Wake
      if ($wasDrag) { try { [IO.File]::WriteAllText($posFile, ([string]$pet.Left + ',' + [string]$pet.Top)) } catch {} }
      else { Show-Menu }
    } elseif ($e.Button -eq 'Right') {
      Wake
      Show-Menu
    }
  } catch { Show-Error $_.Exception.Message }
})

# --- Menu -------------------------------------------------------------------
$script:groups = $null
$script:groupsError = $null

function Load-Groups {
  try {
    $r = Api-Get '/api/pet/models'
    $script:groups = @($r.groups | ForEach-Object { $_ })
    $script:groupsError = $null
  } catch {
    $script:groups = @()
    $script:groupsError = $_.Exception.Message
  }
}

function New-MenuItem([string]$text, [bool]$enabled) {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem
  $item.Text = $text
  $item.Enabled = $enabled
  return $item
}

function Short([string]$text) {
  if ($text.Length -gt 80) { return $text.Substring(0, 80) + '...' }
  return $text
}

function Show-Menu {
  $menu.Items.Clear()
  if ($null -eq $script:groups) {
    $pet.Cursor = [System.Windows.Forms.Cursors]::WaitCursor
    Load-Groups
    $pet.Cursor = [System.Windows.Forms.Cursors]::Default
  }
  $head = New-MenuItem ($PetName) $false
  [void]$menu.Items.Add($head)
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

  if ($script:groupsError) {
    [void]$menu.Items.Add((New-MenuItem ((U 'Liste al\u0131namad\u0131: ') + (Short ([string]$script:groupsError))) $false))
  }
  foreach ($g in $script:groups) {
    $sub = New-MenuItem ([string]$g.label) $true
    $models = @($g.models | ForEach-Object { $_ })
    if ($models.Count -eq 0) {
      $note = if ($g.error) { [string]$g.error } else { U 'Model yok' }
      [void]$sub.DropDownItems.Add((New-MenuItem (Short $note) $false))
    }
    foreach ($m in $models) {
      $item = New-MenuItem ([string]$m.label) $true
      $item.Tag = [string]$g.provider + $TAB + [string]$m.id + $TAB + [string]$m.label
      $item.Add_Click({ param($s, $e)
        try {
          $parts = ([string]$s.Tag).Split([char]9)
          Open-Chat $parts[0] $parts[1] $parts[2]
        } catch { Show-Error $_.Exception.Message }
      })
      [void]$sub.DropDownItems.Add($item)
    }
    [void]$menu.Items.Add($sub)
  }
  if (@($script:groups).Count -eq 0 -and -not $script:groupsError) {
    [void]$menu.Items.Add((New-MenuItem (U 'Model yok: Modeller sekmesinden indir ya da Ayarlar''dan anahtar gir') $false))
  }
  [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

  # Animasyonlari elle oynat.
  $animMenu = New-MenuItem (U 'Animasyon oynat') $true
  foreach ($k in ($Labels.Keys | Sort-Object)) {
    $it = New-MenuItem ([string]$Labels[$k]) $true
    $it.Tag = $k
    $it.Add_Click({ param($s, $e)
      $loops = 2
      foreach ($c in $Customs) { if ($c.key -eq [string]$s.Tag) { $loops = $c.loops } }
      Start-Custom ([string]$s.Tag) $loops
    })
    [void]$animMenu.DropDownItems.Add($it)
  }
  [void]$menu.Items.Add($animMenu)

  if ($script:mode -eq 'sleep') {
    $sleepItem = New-MenuItem (U 'Uyand\u0131r') $true
    $sleepItem.Add_Click({ Wake })
  } else {
    $sleepItem = New-MenuItem (U 'Uyut') $true
    $sleepItem.Add_Click({ $script:custom = $null; Set-Mode 'sleep' 40 90; Sync-Anim })
  }
  [void]$menu.Items.Add($sleepItem)

  $refresh = New-MenuItem (U 'Modelleri yenile') $true
  $refresh.Add_Click({ $script:groups = $null; Show-Menu })
  [void]$menu.Items.Add($refresh)

  $quit = New-MenuItem (U 'Pet''i kapat') $true
  $quit.Add_Click({ $pet.Close() })
  [void]$menu.Items.Add($quit)
  $menu.Show($pet, (New-Object System.Drawing.Point([int]($W / 2), [int]($H / 2))))
}

# --- Sohbet -------------------------------------------------------------------
$script:chatProvider = ''
$script:chatModel = ''
$script:conversationId = $null

function Open-Chat([string]$provider, [string]$model, [string]$label) {
  if ($script:chatModel -ne $model -or $script:chatProvider -ne $provider) {
    $script:conversationId = $null
    $log.Clear()
  }
  $script:chatProvider = $provider
  $script:chatModel = $model
  $title.Text = $PetName + (U ' \u00b7 ') + $label
  Place-Bubble
  $bubble.Show()
  $bubble.Activate()
  [void]$inputBox.Focus()
  Wake
}

function Show-Error([string]$message) {
  if (-not $bubble.Visible) {
    $title.Text = (U 'Bir sorun oldu')
    Place-Bubble
    $bubble.Show()
  }
  Append ($LF + '[' + (U 'Hata: ') + $message + ']' + $LF)
}

$closeBtn.Add_Click({ $bubble.Hide(); Wake })
$bubble.Add_KeyDown({ param($s, $e)
  if ($e.KeyCode -eq 'Escape') { $bubble.Hide(); Wake }
})

# Istek arka planda calisir; olaylar kuyruga duser, arayuz zamanlayicisi bosaltir.
$queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$worker = {
  param($base, $token, $json, $queue, $prepare)
  $tab = [string][char]9
  function Read-Error($resp) {
    $msg = 'HTTP ' + [int]$resp.StatusCode
    try {
      $j = $resp.Content.ReadAsStringAsync().Result | ConvertFrom-Json
      if ($j.error.message) { $msg = [string]$j.error.message }
    } catch {}
    return $msg
  }
  try {
    Add-Type -AssemblyName System.Net.Http
    $client = New-Object System.Net.Http.HttpClient
    $client.Timeout = [TimeSpan]::FromMinutes(15)
    $client.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', $token)
    if ($prepare) {
      $queue.Enqueue('status' + $tab + '{}')
      $content = New-Object System.Net.Http.StringContent($prepare, [Text.Encoding]::UTF8, 'application/json')
      $resp = $client.PostAsync($base + '/api/pet/prepare', $content).Result
      if (-not $resp.IsSuccessStatusCode) { throw (Read-Error $resp) }
    }
    $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, ($base + '/api/chat'))
    $req.Content = New-Object System.Net.Http.StringContent($json, [Text.Encoding]::UTF8, 'application/json')
    $resp = $client.SendAsync($req, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
    if (-not $resp.IsSuccessStatusCode) { throw (Read-Error $resp) }
    $stream = $resp.Content.ReadAsStreamAsync().Result
    $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)
    $evName = ''
    while ($null -ne ($line = $reader.ReadLine())) {
      if ($line.StartsWith('event: ')) { $evName = $line.Substring(7) }
      elseif ($line.StartsWith('data: ')) { $queue.Enqueue($evName + $tab + $line.Substring(6)) }
    }
  } catch {
    $m = $_.Exception.Message
    if ($_.Exception.InnerException) { $m = $_.Exception.InnerException.Message }
    $queue.Enqueue('error' + $tab + (ConvertTo-Json @{ message = $m } -Compress))
  }
  $queue.Enqueue('end' + $tab + '{}')
}

$script:job = $null
function Send-Message {
  $text = $inputBox.Text.Trim()
  if (-not $text -or $script:busy) { return }
  $inputBox.Text = ''
  Append ((U 'Sen: ') + $text + $LF + $PetName + ': ')
  # Soru hangi dilde soruldaysa o dilde cevap: kullanicinin sistem yonergesini ezmez, ardina eklenir.
  $body = @{ message = $text; effortPrompt = 'Always reply in the same language as the user''s latest message.' }
  if ($script:chatProvider) { $body.provider = $script:chatProvider }
  if ($script:chatModel) { $body.model = $script:chatModel }
  if ($script:conversationId) { $body.conversationId = $script:conversationId }
  $json = ConvertTo-Json $body -Compress
  $prepare = $null
  if ($script:chatProvider -eq 'llamacpp' -and $script:chatModel) {
    $prepare = ConvertTo-Json @{ provider = 'llamacpp'; model = $script:chatModel } -Compress
  }
  $script:busy = $true
  $send.Enabled = $false
  Wake
  $ps = [powershell]::Create()
  [void]$ps.AddScript($worker).AddArgument($Base).AddArgument($Token).AddArgument($json).AddArgument($queue).AddArgument($prepare)
  $script:job = @{ ps = $ps; handle = $ps.BeginInvoke() }
}
$send.Add_Click({ try { Send-Message } catch { Show-Error $_.Exception.Message } })

$pump = New-Object System.Windows.Forms.Timer
$pump.Interval = 60
$pump.Add_Tick({
  $item = $null
  while ($queue.TryDequeue([ref]$item)) {
    try {
      $cut = $item.IndexOf($TAB)
      $name = $item.Substring(0, $cut)
      $data = $item.Substring($cut + 1) | ConvertFrom-Json
      switch ($name) {
        'status' { Append (U '(yerel model y\u00fckleniyor, biraz s\u00fcrebilir...) ') }
        'conversation' { $script:conversationId = $data.id }
        'text' { Append ([string]$data.delta) }
        'error' { Append ($LF + '[' + (U 'Hata: ') + [string]$data.message + ']') }
        'end' {
          Append ($LF + $LF)
          $script:busy = $false
          $send.Enabled = $true
          if ($script:job) {
            try { [void]$script:job.ps.EndInvoke($script:job.handle) } catch {}
            $script:job.ps.Dispose()
            $script:job = $null
          }
          Wake
        }
      }
    } catch {}
  }
})

$pet.Add_Shown({
  Play 'idle' 0
  $animTimer.Start(); $motion.Start(); $parentTimer.Start(); $pump.Start()
})
$pet.Add_FormClosed({
  $animTimer.Stop(); $motion.Stop(); $parentTimer.Stop(); $pump.Stop()
  try { [IO.File]::WriteAllText($posFile, ([string]$pet.Left + ',' + [string]$pet.Top)) } catch {}
  $bubble.Close()
})
[System.Windows.Forms.Application]::Run($pet)
`;

const PET_DIR = path.join(DATA_DIR, "pet");
const SCRIPT_PATH = path.join(PET_DIR, "pet.ps1");
const PID_FILE = path.join(PET_DIR, "pet.pid");
const CONFIG_PATH = path.join(PET_DIR, "config.json");

export interface PetImage {
  base64: string;
  mimeType?: string;
}

/** Yerleşik animasyon yuvaları. `idle` zorunlu; boş kalanlar ona düşer. */
export const BUILTIN_PET_SLOTS = ["idle", "walk", "talk", "flee", "sleep", "drag", "fall"] as const;

export interface PetAnimation {
  /** Yerleşikler için yuva adı, özel animasyonlar için benzersiz kısa anahtar. */
  key: string;
  label: string;
  kind: "builtin" | "custom";
  /** Özel animasyon: boşta rastgele mi oynar, yoksa yalnızca menüden mi. */
  trigger?: "random" | "menu";
  /** Özel animasyon bir kez tetiklenince kaç tur oynar. */
  loops?: number;
  image: PetImage;
}

export interface PetProfile {
  name: string;
  /** 0.25 - 4 */
  scale: number;
  /** Çizimin baktığı yön; pet gittiği yöne göre aynalanır. */
  facing: "left" | "right";
  movement: "none" | "horizontal" | "free";
  gravity: boolean;
  /** Her adımda piksel (1-12). */
  speed: number;
  flee: boolean;
  sleep: boolean;
  sleepAfterSec: number;
  animations: PetAnimation[];
}

let server: { port: number; token: string } | null = null;
let child: ChildProcess | null = null;
let lastError: string | null = null;

/** main.ts sunucu açılınca çağırır; pet sohbet için bu adrese bağlanır. */
export function setPetServer(port: number, token: string): void {
  server = { port, token };
}

export function petStatus(): { supported: boolean; running: boolean; error: string | null } {
  return { supported: IS_WINDOWS, running: child !== null && child.exitCode === null, error: lastError };
}

const EXTENSIONS: Record<string, string> = {
  "image/gif": "gif",
  "image/png": "png",
  "image/jpeg": "jpg",
};

/** GIF dışındaki görseller de çalışır, ama animasyon yalnızca GIF'te olur. */
export function decodePetImage(image: PetImage): Buffer {
  const type = (image.mimeType ?? "image/gif").toLowerCase();
  if (type === "image/webp") throw new Error("Windows pet penceresi WebP açamaz; GIF ya da PNG seçin.");
  if (!EXTENSIONS[type]) throw new Error("Pet için GIF, PNG ya da JPG seçin.");
  const buffer = Buffer.from(image.base64, "base64");
  if (buffer.length === 0) throw new Error("Görsel boş.");
  return buffer;
}

export function isAsciiScript(script: string): boolean {
  return /^[\x00-\x7f]*$/.test(script);
}

export interface PetFiles {
  config: Record<string, unknown>;
  files: Array<{ name: string; data: Buffer }>;
}

/**
 * Profili betiğin okuyacağı config.json ile animasyon dosyalarına çevirir.
 * Saf: diske yazmaz, test edilebilir. Dosya adları anahtardan değil sıradan
 * türetilir; kullanıcının yazdığı ad yol olarak kullanılmaz.
 */
export function buildPetFiles(profile: PetProfile): PetFiles {
  if (!profile.animations.some((a) => a.key === "idle")) {
    throw new Error("Durma animasyonu seçilmeli.");
  }
  const seen = new Set<string>();
  const files: PetFiles["files"] = [];
  const animations = profile.animations.map((animation, index) => {
    if (seen.has(animation.key)) throw new Error(`Aynı animasyon iki kez var: ${animation.label}`);
    seen.add(animation.key);
    const data = decodePetImage(animation.image);
    const ext = EXTENSIONS[(animation.image.mimeType ?? "image/gif").toLowerCase()];
    const name = `anim-${index}.${ext}`;
    files.push({ name, data });
    return {
      key: animation.key,
      label: animation.label,
      kind: animation.kind,
      trigger: animation.trigger ?? "menu",
      loops: Math.min(10, Math.max(1, Math.round(animation.loops ?? 1))),
      file: name,
    };
  });
  const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
  return {
    config: {
      name: profile.name.trim() || "Pet",
      scale: clamp(profile.scale, 0.25, 4),
      facing: profile.facing,
      movement: profile.movement,
      gravity: profile.gravity && profile.movement !== "free",
      speed: Math.round(clamp(profile.speed, 1, 12)),
      flee: profile.flee,
      sleep: profile.sleep,
      sleepAfterSec: Math.round(clamp(profile.sleepAfterSec, 10, 3600)),
      animations,
    },
    files,
  };
}

function writeFiles(built: PetFiles): void {
  fs.mkdirSync(PET_DIR, { recursive: true });
  // Eski animasyonlar silinir; yeni profil daha az yuva kullanıyor olabilir.
  for (const entry of fs.readdirSync(PET_DIR)) {
    if (/^(anim-\d+\.(gif|png|jpg)|active\.gif|idle\.gif)$/.test(entry)) {
      fs.rmSync(path.join(PET_DIR, entry), { force: true });
    }
  }
  // BOM ile yaz: PowerShell 5.1 dosyayı böylece UTF-8 okur.
  fs.writeFileSync(SCRIPT_PATH, "﻿" + PET_PS1.trim() + "\r\n", "utf8");
  for (const file of built.files) fs.writeFileSync(path.join(PET_DIR, file.name), file.data);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(built.config, null, 2), "utf8");
}

export function startPet(profile: PetProfile): void {
  if (!IS_WINDOWS) throw new Error(PET_UNSUPPORTED);
  if (!server) throw new Error("Sunucu henüz hazır değil.");
  const built = buildPetFiles(profile);
  stopPet();
  killPrevious();
  writeFiles(built);
  lastError = null;
  const proc = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", SCRIPT_PATH],
    {
      env: {
        ...process.env,
        STUDIO_PET_PORT: String(server.port),
        STUDIO_PET_TOKEN: server.token,
        STUDIO_PET_DIR: PET_DIR,
        STUDIO_PET_PARENT: String(process.pid),
      },
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-4000);
  });
  proc.on("exit", (code) => {
    if (code && code !== 0) {
      lastError = stderr.trim().slice(-600) || `Pet kapandı (kod ${code}).`;
      console.error(`[pet] kapandı (kod ${code}): ${stderr.trim()}`);
    }
    if (child === proc) child = null;
  });
  child = proc;
  if (proc.pid) fs.writeFileSync(PID_FILE, String(proc.pid));
}

/**
 * Önceki oturumdan kalan pet'i kapatır (sunucu çökerse pet sahipsiz kalabilir).
 * PID başka bir sürece geçmiş olabilir; yalnızca PowerShell ise öldürülür.
 */
function killPrevious(): void {
  let pid = 0;
  try {
    pid = Number.parseInt(fs.readFileSync(PID_FILE, "utf8"), 10);
  } catch {
    return;
  }
  fs.rmSync(PID_FILE, { force: true });
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  const list = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (!/powershell/i.test(list.stdout ?? "")) return;
  try {
    process.kill(pid);
  } catch {
    // zaten kapanmış
  }
}

export function stopPet(): void {
  if (!child) return;
  if (child.exitCode === null) child.kill();
  child = null;
  fs.rmSync(PID_FILE, { force: true });
}
