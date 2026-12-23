# =====================================================================
# تشغيل قاعدة بيانات وزنة ونشرها للموقع بأمر واحد:
#   1) يشغّل PocketBase محلياً (لو مو شغّال) على 127.0.0.1:8095
#   2) يفتح نفق Cloudflare مؤقت (trycloudflare.com) إلى PocketBase
#   3) يحدّث PB_URL في Worker تلقائياً بعنوان النفق الجديد
# الموقع يقرأ دائماً من عنوان الـ Worker الثابت:
#   https://waznah-admin-bff.waznah.workers.dev/public
# فما يحتاج تعدّل أي كود لما يتغيّر عنوان النفق.
#
# التشغيل:  powershell -ExecutionPolicy Bypass -File scripts\start-db.ps1
# الإيقاف:  Ctrl+C (يوقف النفق، ويوقف PocketBase لو السكربت هو اللي شغّله)
# =====================================================================
param(
  [string]$PocketBaseDir = 'C:\Users\lol\Downloads\pocketbase_0.39.11_windows_amd64',
  [int]$Port = 8095,
  [string]$Cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$workerDir = Join-Path $root 'cloudflare-worker'
$logDir = Join-Path $root '.run'
New-Item -ItemType Directory -Force $logDir | Out-Null
$pbStarted = $null
$tunnel = $null

function Test-PocketBase {
  try { (Invoke-WebRequest "http://127.0.0.1:$Port/api/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}

try {
  # 1) PocketBase
  if (Test-PocketBase) {
    Write-Host "PocketBase شغّال مسبقاً على المنفذ $Port." -ForegroundColor Green
  } else {
    Write-Host "تشغيل PocketBase على المنفذ $Port..."
    $pbStarted = Start-Process -FilePath (Join-Path $PocketBaseDir 'pocketbase.exe') `
      -ArgumentList @('serve', '--http', "127.0.0.1:$Port", '--dir', (Join-Path $PocketBaseDir 'pb_data')) `
      -WorkingDirectory $PocketBaseDir -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $logDir 'pocketbase.out.log') -RedirectStandardError (Join-Path $logDir 'pocketbase.err.log')
    for ($i = 0; $i -lt 20 -and -not (Test-PocketBase); $i++) { Start-Sleep -Milliseconds 500 }
    if (-not (Test-PocketBase)) { throw "PocketBase ما اشتغل. راجع $logDir\pocketbase.err.log" }
    Write-Host "PocketBase جاهز." -ForegroundColor Green
  }

  # 2) نفق Cloudflare المؤقت
  # cloudflared يكتب سجله على stderr؛ والشبكة أحياناً تفشل أول طلب، فنعيد المحاولة.
  $tunnelLog = Join-Path $logDir 'cloudflared.log'
  $tunnelUrl = $null
  for ($attempt = 1; $attempt -le 3 -and -not $tunnelUrl; $attempt++) {
    Remove-Item $tunnelLog -ErrorAction SilentlyContinue
    Write-Host "فتح نفق Cloudflare (محاولة $attempt)..."
    $tunnel = Start-Process -FilePath $Cloudflared `
      -ArgumentList @('tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port") `
      -WindowStyle Hidden -PassThru `
      -RedirectStandardError $tunnelLog -RedirectStandardOutput (Join-Path $logDir 'cloudflared.out.log')
    for ($i = 0; $i -lt 60 -and -not $tunnelUrl -and -not $tunnel.HasExited; $i++) {
      Start-Sleep -Seconds 1
      if (Test-Path $tunnelLog) {
        $m = Select-String -Path $tunnelLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
        if ($m) { $tunnelUrl = $m.Matches[0].Value }
      }
    }
    if (-not $tunnelUrl) {
      if (-not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
      Write-Host "فشلت المحاولة $attempt. آخر سطور السجل:" -ForegroundColor Yellow
      Get-Content $tunnelLog -Tail 3 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $_" }
      Start-Sleep -Seconds 3
    }
  }
  if (-not $tunnelUrl) { throw "ما قدرت أفتح النفق بعد 3 محاولات. راجع $tunnelLog" }
  Write-Host "عنوان النفق: $tunnelUrl" -ForegroundColor Green

  # انتظار وصول النفق فعلياً قبل تحديث الـ Worker
  for ($i = 0; $i -lt 30; $i++) {
    try { if ((Invoke-WebRequest "$tunnelUrl/api/health" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { break } } catch {}
    Start-Sleep -Seconds 2
  }

  # 3) تحديث PB_URL في Worker
  Write-Host "تحديث PB_URL في Worker..."
  Push-Location $workerDir
  # Avast يعترض بعض اتصالات Node ويعيد توقيعها بشهادته؛ هذا يخلي Node يثق
  # بشهادات ويندوز (ومنها شهادة Avast) بدل ما يفشل الاتصال.
  $env:NODE_OPTIONS = '--use-system-ca'
  try {
    $tunnelUrl | npx wrangler secret put PB_URL
    if ($LASTEXITCODE -ne 0) { throw "فشل تحديث PB_URL (هل سجّلت دخول wrangler؟ شغّل: npx wrangler login)" }
  } finally { Pop-Location }

  Write-Host ""
  Write-Host "جاهز. الموقع يقرأ البيانات الحية الآن عبر:" -ForegroundColor Green
  Write-Host "  https://waznah-admin-bff.waznah.workers.dev/public"
  Write-Host "خلّ هذي النافذة مفتوحة. Ctrl+C للإيقاف."
  Wait-Process -Id $tunnel.Id
  Write-Host "النفق توقف." -ForegroundColor Yellow
}
finally {
  if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
  if ($pbStarted -and -not $pbStarted.HasExited) { Stop-Process -Id $pbStarted.Id -Force -ErrorAction SilentlyContinue }
}
