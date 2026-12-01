<#
  EXPO AI Agent - Lector de Outlook (SOLO LECTURA)

  Lee los correos nuevos del buzón exportorders en el Outlook clásico de esta PC y los manda a
  EXPO AI Agent para crear las órdenes de compra. Corre cada 2 minutos con el Programador de tareas.

  Qué NO hace: no envía, no responde, no reenvía, no mueve, no borra ni marca como leído ningún
  correo. Solo lee. Para no repetir, anota en esta PC qué correos ya mandó.

  Uso manual:
    powershell -ExecutionPolicy Bypass -File lector-outlook.ps1 -Prueba   # muestra qué mandaría, sin mandar nada
    powershell -ExecutionPolicy Bypass -File lector-outlook.ps1           # una vuelta real
#>
param(
  [string]$Carpeta = "$env:LOCALAPPDATA\EXPO-AI-Agent",
  [switch]$Prueba
)
$ErrorActionPreference = 'Stop'
$Version = '1.0'
$config = Get-Content (Join-Path $Carpeta 'config.json') -Raw | ConvertFrom-Json
$logArchivo = Join-Path $Carpeta 'lector.log'
$estadoArchivo = Join-Path $Carpeta 'procesados.json'
$MaxAdjunto = 12MB

function Escribir-Log([string]$texto) {
  $linea = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $texto"
  Add-Content -Path $logArchivo -Value $linea -Encoding UTF8
  if ($Prueba) { Write-Output $linea }
  # El registro no crece sin límite: se conservan las últimas 2000 líneas.
  if ((Get-Item $logArchivo).Length -gt 1MB) { $u = Get-Content $logArchivo -Tail 2000; Set-Content $logArchivo $u -Encoding UTF8 }
}

# Clave de la ingesta: guardada cifrada para este usuario de Windows (DPAPI), nunca en texto plano.
function Leer-Clave {
  $seguro = Get-Content (Join-Path $Carpeta 'clave.txt') | ConvertTo-SecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($seguro)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

# Correos ya mandados (id → fecha). Se olvidan los de más de 45 días.
$procesados = @{}
if (Test-Path $estadoArchivo) { (Get-Content $estadoArchivo -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $procesados[$_.Name] = $_.Value } }
$limiteOlvido = (Get-Date).AddDays(-45).ToString('s')
foreach ($k in @($procesados.Keys)) { if ($procesados[$k] -lt $limiteOlvido) { $procesados.Remove($k) } }

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http
$http = New-Object System.Net.Http.HttpClient
$http.Timeout = [TimeSpan]::FromSeconds(120)
if (-not $Prueba) { $http.DefaultRequestHeaders.Authorization = New-Object System.Net.Http.Headers.AuthenticationHeaderValue('Bearer', (Leer-Clave)) }
$base = $config.url.TrimEnd('/')

function Texto([string]$v) { return New-Object System.Net.Http.StringContent($v, [Text.Encoding]::UTF8) }
# Nombre de archivo apto para el encabezado HTTP (ASCII): saca tildes y reemplaza otros caracteres.
function Nombre-Ascii([string]$n) {
  $s = $n.Normalize([Text.NormalizationForm]::FormD) -replace '\p{Mn}', ''
  return ($s -replace '[^\x20-\x7E]', '_' -replace '"', "'")
}
# Agrega una parte al formulario con el nombre entre comillas (Cloudflare lo exige; .NET no las pone).
function Agregar-Parte($formulario, $contenido, [string]$campo, [string]$archivo) {
  $cd = New-Object System.Net.Http.Headers.ContentDispositionHeaderValue('form-data')
  $cd.Name = '"' + $campo + '"'
  if ($archivo) { $cd.FileName = '"' + (Nombre-Ascii $archivo) + '"' }
  $contenido.Headers.ContentDisposition = $cd
  $formulario.Add($contenido)
}

$vistos = 0; $enviados = 0; $ignorados = 0; $errorGeneral = $null
$tmp = Join-Path $env:TEMP ("expo-lector-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  # Usa el Outlook que ya está abierto; si está cerrado, no hace nada (no abre Outlook por su cuenta).
  try { $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch { $outlook = $null }
  if (-not $outlook) { throw 'Outlook no está abierto en esta PC' }
  $ns = $outlook.GetNamespace('MAPI')
  $bandeja = $null
  foreach ($s in $ns.Stores) { if ($s.DisplayName -eq $config.buzon) { $bandeja = $s.GetDefaultFolder(6); break } }
  if (-not $bandeja) { $r = $ns.CreateRecipient($config.buzon); [void]$r.Resolve(); $bandeja = $ns.GetSharedDefaultFolder($r, 6) }

  $desde = (Get-Date).AddDays(-[double]$config.diasAtras)
  $items = $bandeja.Items
  $items.Sort('[ReceivedTime]', $true)
  $m = $items.GetFirst()
  while ($m -ne $null) {
    if ($m.Class -eq 43) {  # 43 = correo
      if ($m.ReceivedTime -lt $desde) { break }
      $vistos++
      $pa = $m.PropertyAccessor
      $id = $null
      try { $id = $pa.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x1035001F') } catch { }
      if (-not $id) { $id = $m.EntryID }
      if (-not $procesados.ContainsKey($id)) {
        $remitente = $m.SenderEmailAddress
        if ($m.SenderEmailType -eq 'EX') { try { $remitente = $m.Sender.GetExchangeUser().PrimarySmtpAddress } catch { } }
        # Adjuntos de la orden: archivos reales (no imágenes incrustadas en la firma ni ocultos).
        $archivos = @()
        foreach ($a in $m.Attachments) {
          if ($a.Type -ne 1) { continue }  # 1 = archivo adjunto
          $oculto = $false; $cid = ''
          try { $oculto = [bool]$a.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x7FFE000B') } catch { }
          try { $cid = [string]$a.PropertyAccessor.GetProperty('http://schemas.microsoft.com/mapi/proptag/0x3712001F') } catch { }
          if ($oculto -or ($cid -and $a.FileName -match '\.(png|jpe?g|gif|bmp)$')) { continue }
          if ($a.Size -gt $MaxAdjunto) { continue }
          $nombre = ($a.FileName -replace '[\\/:*?"<>|]', '_')
          $ruta = Join-Path $tmp ("{0}-{1}" -f $archivos.Count, $nombre)
          $a.SaveAsFile($ruta)
          $archivos += [pscustomobject]@{ Nombre = $a.FileName; Ruta = $ruta }
        }
        $fecha = $m.ReceivedTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        if ($Prueba) {
          Escribir-Log ("[PRUEBA] mandaría: {0} | {1} | {2} | adjuntos: {3}" -f $fecha, $remitente, $m.Subject, (($archivos | ForEach-Object { $_.Nombre }) -join ', '))
        } else {
          $form = New-Object System.Net.Http.MultipartFormDataContent
          Agregar-Parte $form (Texto $id) 'messageId'; Agregar-Parte $form (Texto ([string]$remitente)) 'remitente'
          Agregar-Parte $form (Texto ([string]$m.Subject)) 'asunto'; Agregar-Parte $form (Texto $fecha) 'fecha'
          if ($archivos.Count -gt 0) {
            $cuerpo = [string]$m.Body; if ($cuerpo.Length -gt 8000) { $cuerpo = $cuerpo.Substring(0, 8000) }
            Agregar-Parte $form (Texto $cuerpo) 'cuerpo'
            foreach ($f in $archivos) { Agregar-Parte $form (New-Object System.Net.Http.ByteArrayContent(, [IO.File]::ReadAllBytes($f.Ruta))) 'files' $f.Nombre }
            # Copia del correo original (.msg) para la trazabilidad.
            $msg = Join-Path $tmp ("original-{0}.msg" -f $vistos)
            try { $m.SaveAs($msg, 3); Agregar-Parte $form (New-Object System.Net.Http.ByteArrayContent(, [IO.File]::ReadAllBytes($msg))) 'original' 'original.msg' } catch { }
          }
          $resp = $http.PostAsync("$base/api/correos/ingesta", $form).Result
          $txt = $resp.Content.ReadAsStringAsync().Result
          if ($resp.IsSuccessStatusCode) {
            $procesados[$id] = (Get-Date).ToString('s')
            $estado = ($txt | ConvertFrom-Json).estado
            if ($estado -eq 'creada') { $enviados++ } else { $ignorados++ }
            Escribir-Log ("{0}: {1} | {2}" -f $estado, $remitente, $m.Subject)
          } else {
            Escribir-Log ("ERROR {0} al mandar '{1}': {2}" -f [int]$resp.StatusCode, $m.Subject, $txt)
            if ([int]$resp.StatusCode -in 401, 503) { throw "La app rechazó la clave ($([int]$resp.StatusCode))" }
          }
          $form.Dispose()
        }
      }
    }
    $m = $items.GetNext()
  }
} catch {
  $errorGeneral = $_.Exception.Message
  Escribir-Log "ERROR: $errorGeneral"
} finally {
  if (-not $Prueba) {
    $procesados | ConvertTo-Json | Set-Content $estadoArchivo -Encoding UTF8
    # Latido: la app muestra "Conectado" y la hora de la última lectura.
    try {
      $cuerpoLatido = @{ vistos = $vistos; enviados = $enviados; ignorados = $ignorados; error = $errorGeneral; buzon = [string]$config.buzon } | ConvertTo-Json -Compress
      [void]$http.PostAsync("$base/api/correos/ingesta/latido", (New-Object System.Net.Http.StringContent($cuerpoLatido, [Text.Encoding]::UTF8, 'application/json'))).Result
    } catch { Escribir-Log "No se pudo avisar a la app: $($_.Exception.Message)" }
  }
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  Escribir-Log ("Vuelta v{0}: {1} correos vistos, {2} órdenes nuevas, {3} sin adjuntos o repetidos{4}" -f $Version, $vistos, $enviados, $ignorados, $(if ($Prueba) { ' (PRUEBA: no se mandó nada)' } else { '' }))
}
