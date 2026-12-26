@echo off
setlocal
where nvidia-smi.exe >nul 2>nul
if errorlevel 1 (
  echo NVIDIA System Management Interface is not available in PATH.
  echo No VRAM measurement was made.
  pause
  exit /b 1
)
echo GPU memory is measured for the entire board, including other programs.
echo Close unrelated GPU workloads. Keep the editor idle for the first 10 samples.
echo Then preview or export your project. Press ENTER here to stop recording.
powershell.exe -NoProfile -Command "$ErrorActionPreference='Stop'; $out=Join-Path ([Environment]::GetFolderPath('MyDocuments')) ('Montazhnaya-VRAM-'+(Get-Date -Format yyyyMMdd-HHmmss)+'-'+$PID+'.csv'); $i=0; Write-Host $out; do { $stamp=Get-Date -Format o; $result= & nvidia-smi.exe '--query-gpu=index,name,memory.used,memory.total' '--format=csv,noheader,nounits'; if($LASTEXITCODE -ne 0){throw 'nvidia-smi failed'}; foreach($line in $result){$fields=$line -split ', *'; if($fields.Count -ne 4 -or $fields[2] -notmatch '^[0-9]+$' -or $fields[3] -notmatch '^[0-9]+$'){throw 'No numeric memory readings'}; [pscustomobject]@{Time=$stamp;GPU=$fields[0];Name=$fields[1];UsedMiB=[int]$fields[2];TotalMiB=[int]$fields[3]} | Export-Csv -LiteralPath $out -NoTypeInformation -Append -Encoding UTF8}; $i++; if($i -eq 10){Write-Host 'Start preview or export now.'}; Start-Sleep -Milliseconds 1000 } until([Console]::KeyAvailable -and [Console]::ReadKey($true).Key -eq 'Enter'); Import-Csv -LiteralPath $out | Group-Object GPU | ForEach-Object { $samples=@($_.Group | ForEach-Object {[int]$_.UsedMiB}); $peak=($samples | Measure-Object -Maximum).Maximum; Write-Host GPU $_.Name - Samples $samples.Count - FirstMiB $samples[0] - PeakMiB $peak }; Write-Host $out"
if errorlevel 1 (
  echo Measurement failed. Check the message above.
  pause
  exit /b 1
)
pause
