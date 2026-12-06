# Saves your LizTV changes to GitHub, redeploys the TV app and refreshes the channel list.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Start-Transcript -Path "$here\update-log.txt" -Force | Out-Null
Set-Location $here
$login = (gh api user --jq .login).Trim()
git add -A
git -c user.name="$login" -c user.email="$login@users.noreply.github.com" commit -m "Update LizTV"
git -c user.name="$login" -c user.email="$login@users.noreply.github.com" pull --rebase origin main
git push origin main
Set-Location "$here\worker"
npx --yes wrangler deploy
Set-Location $here
gh workflow run update.yml --repo "$login/liztv"
Write-Host "Done. Channel list refresh started (takes a few minutes)." -ForegroundColor Green
Stop-Transcript | Out-Null
Read-Host "Press Enter to close"
