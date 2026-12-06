$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Start-Transcript -Path "$here\finish-log.txt" -Force | Out-Null
Set-Location $here
Write-Host "Approve the extra GitHub permission in your browser (press Enter when asked)." -ForegroundColor Yellow
gh auth refresh -h github.com -s workflow
gh auth setup-git
git push -u origin main
Start-Sleep 8
gh workflow run update.yml --repo emcloudai/liztv
Start-Sleep 5
gh run list --repo emcloudai/liztv --limit 3
Write-Host "Done. You can close this window." -ForegroundColor Green
Stop-Transcript | Out-Null
Read-Host "Press Enter to close"
