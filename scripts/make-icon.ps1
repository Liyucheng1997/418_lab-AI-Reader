# 生成应用图标 build/icon.png（1024×1024）：主题蓝圆角底 + 白色的神庙三角山花，下面是一本打开的书
Add-Type -AssemblyName System.Drawing
$size = 1024
$bmp = New-Object System.Drawing.Bitmap $size, $size
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.PixelOffsetMode = 'HighQuality'
$g.Clear([System.Drawing.Color]::Transparent)

function P([float]$x, [float]$y) { New-Object System.Drawing.PointF $x, $y }

# 主题蓝圆角底（$d 是圆角直径）
$pad = 64; $d = 416; $w = $size - 2 * $pad
$bg = New-Object System.Drawing.Drawing2D.GraphicsPath
$bg.AddArc($pad, $pad, $d, $d, 180, 90)
$bg.AddArc($pad + $w - $d, $pad, $d, $d, 270, 90)
$bg.AddArc($pad + $w - $d, $pad + $w - $d, $d, $d, 0, 90)
$bg.AddArc($pad, $pad + $w - $d, $d, $d, 90, 90)
$bg.CloseFigure()
$g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(0, 113, 227))), $bg)

# 三个白色块：山花、左页、右页；描边只为了把尖角磨圆一点
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
$edge = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 20
$edge.LineJoin = 'Round'
$shapes = @(
  @((P 512 230), (P 796 420), (P 228 420)),
  @((P 228 494), (P 480 560), (P 480 802), (P 228 736)),
  @((P 796 494), (P 544 560), (P 544 802), (P 796 736))
)
foreach ($s in $shapes) {
  $pts = [System.Drawing.PointF[]]$s
  $g.FillPolygon($white, $pts)
  $g.DrawPolygon($edge, $pts)
}

$out = Join-Path $PSScriptRoot '..\build'
New-Item -ItemType Directory -Force $out | Out-Null
$bmp.Save((Join-Path $out 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"icon saved"
