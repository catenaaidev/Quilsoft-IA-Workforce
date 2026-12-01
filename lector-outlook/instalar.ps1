<#
  EXPO AI Agent - Instalar el lector de Outlook en esta PC.

  1. Guarda la configuración y la clave de la ingesta (cifrada para este usuario de Windows).
  2. Copia el lector a %LOCALAPPDATA%\EXPO-AI-Agent.
  3. Crea la tarea "EXPO AI Agent - lector de correo" que corre cada 2 minutos mientras el usuario
     tiene la sesión abierta (Outlook tiene que estar abierto).

  Uso:  powershell -ExecutionPolicy Bypass -File instalar.ps1
  Pide la clave que entrega quien administra EXPO AI Agent (no se muestra en pantalla).
#>
param(
  [string]$Url = 'https://quilsoft-ia-workforce.besa-junin.workers.dev',
  [string]$Buzon = 'exportorders@catenazapata.com',
  [int]$DiasAtras = 7,
  [int]$Minutos = 2,
  [System.Security.SecureString]$Clave
)
$ErrorActionPreference = 'Stop'
$carpeta = "$env:LOCALAPPDATA\EXPO-AI-Agent"
function Fallar([string]$texto) { Write-Host ''; Write-Host "NO SE INSTALÓ: $texto" -ForegroundColor Red; exit 1 }
Write-Host 'EXPO AI Agent - instalación del lector de Outlook' -ForegroundColor Cyan

# 1. Outlook clásico instalado y abierto, con el buzón de las órdenes.
if (-not (Test-Path 'Registry::HKEY_CLASSES_ROOT\Outlook.Application')) { Fallar 'Outlook clásico (de escritorio) no está instalado en este equipo. El "Outlook nuevo" no sirve.' }
try { $ol = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { $ol = $null }
if (-not $ol) { Fallar 'Outlook no está abierto. Abrilo con la cuenta que tiene el buzón y volvé a ejecutar el instalador.' }
$ns = $ol.GetNamespace('MAPI')
$hayBuzon = $false
foreach ($s in $ns.Stores) { if ($s.DisplayName -eq $Buzon) { $hayBuzon = $true } }
if (-not $hayBuzon) {
  try { $r = $ns.CreateRecipient($Buzon); [void]$r.Resolve(); [void]$ns.GetSharedDefaultFolder($r, 6); $hayBuzon = $true } catch { }
}
if (-not $hayBuzon) { Fallar "El buzón $Buzon no está en este Outlook. Agregá la cuenta o el buzón compartido en Outlook." }
Write-Host "  OK  Outlook abierto con el buzón $Buzon"

# 2. Conexión con la app y clave correcta (sin crear nada: se manda un pedido vacío).
if (-not $Clave) { $Clave = Read-Host -AsSecureString 'Pegá la clave del lector (no se ve al escribir)' }
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Clave)
try { $texto = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http
try {
  $http = New-Object System.Net.Http.HttpClient
  $req = New-Object System.Net.Http.HttpRequestMessage('POST', "$($Url.TrimEnd('/'))/api/correos/ingesta")
  $req.Headers.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', $texto)
  $req.Content = New-Object System.Net.Http.MultipartFormDataContent
  $codigo = [int]$http.SendAsync($req).Result.StatusCode
} catch { Fallar "Este equipo no llega a $Url. Revisá la salida a internet (HTTPS) o el proxy. Detalle: $($_.Exception.InnerException.Message)" }
if ($codigo -eq 401) { Fallar 'La clave no es correcta. Copiala de nuevo, sin espacios.' }
if ($codigo -eq 503) { Fallar 'La app todavía no tiene configurada la recepción. Avisá a quien administra EXPO AI Agent.' }
if ($codigo -ne 400) { Fallar "Respuesta inesperada de la app (HTTP $codigo)." }
Write-Host "  OK  Conexión con EXPO AI Agent y clave correcta"
Remove-Variable texto

# 3. Instalación.
New-Item -ItemType Directory -Force -Path $carpeta | Out-Null
Copy-Item -Path (Join-Path $PSScriptRoot 'lector-outlook.ps1') -Destination $carpeta -Force
$Clave | ConvertFrom-SecureString | Set-Content (Join-Path $carpeta 'clave.txt')
@{ url = $Url; buzon = $Buzon; diasAtras = $DiasAtras } | ConvertTo-Json | Set-Content (Join-Path $carpeta 'config.json') -Encoding UTF8

$nombre = 'EXPO AI Agent - lector de correo'
$accion = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$carpeta\lector-outlook.ps1`""
$repetir = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $Minutos) -RepetitionDuration (New-TimeSpan -Days 3650)
$alIniciar = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$ajustes = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$quien = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $nombre -Action $accion -Trigger @($repetir, $alIniciar) -Settings $ajustes -Principal $quien -Description 'Lee (solo lectura) los correos nuevos de exportorders en Outlook y los manda a EXPO AI Agent.' -Force | Out-Null

Write-Host "  OK  Tarea programada '$nombre' (cada $Minutos minutos)"
Write-Host ''
Write-Host "Correos de los últimos $DiasAtras días que va a leer (vista previa, todavía no se manda nada):" -ForegroundColor Cyan
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$carpeta\lector-outlook.ps1" -Carpeta $carpeta -Prueba
Write-Host ''
Write-Host "LISTO. En unos minutos los correos con adjuntos aparecen en EXPO AI Agent > Órdenes de compra." -ForegroundColor Green
Write-Host "Importante: dejar la sesión de Windows abierta y Outlook abierto (en un servidor: desconectar el escritorio remoto, NO cerrar sesión)."
Write-Host "Registro de lo que hace: $carpeta\lector.log"
