# EXPO AI Agent - Quitar el lector de Outlook de esta PC (tarea programada, clave y registros).
Unregister-ScheduledTask -TaskName 'EXPO AI Agent - lector de correo' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\EXPO-AI-Agent" -ErrorAction SilentlyContinue
Write-Output 'Lector de Outlook quitado. Los correos de Outlook no se tocaron.'
