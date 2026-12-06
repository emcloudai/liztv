# LizTV one-time setup: creates the GitHub repo, starts the first channel check, deploys the TV app.
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Start-Transcript -Path "$here\setup-log.txt" -Force | Out-Null
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User') }
Write-Host "=== LizTV setup ===" -ForegroundColor Cyan

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Write-Host "Installing Git..."; winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements; Refresh-Path }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Write-Host "Installing GitHub CLI..."; winget install -e --id GitHub.cli --accept-source-agreements --accept-package-agreements; Refresh-Path }

# 1. GitHub sign-in (you approve it in your browser)
gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
  Write-Host ""
  Write-Host "STEP 1: Sign in to GitHub. Press Enter when asked, then approve in the browser." -ForegroundColor Yellow
  gh auth login --hostname github.com --git-protocol https --web
}
gh auth setup-git
$login = (gh api user --jq .login).Trim()
Write-Host "GitHub user: $login"

# 2. Create the repo and upload LizTV
Set-Location $here
New-Item -ItemType Directory -Force "$here\.github\workflows" | Out-Null
Copy-Item "$here\workflow-update.yml" "$here\.github\workflows\update.yml" -Force
if (-not (Test-Path "$here\.git")) { git init -b main | Out-Null }
git add -A
git -c user.name="$login" -c user.email="$login@users.noreply.github.com" commit -m "LizTV setup" | Out-Null
gh repo view "$login/liztv" *> $null
if ($LASTEXITCODE -ne 0) {
  gh repo create liztv --public --source . --remote origin --push
} else {
  git remote remove origin 2>$null
  git remote add origin "https://github.com/$login/liztv.git"
  git push -u origin main --force
}
Start-Sleep 8
Write-Host "Starting the first channel check..."
gh workflow run update.yml --repo "$login/liztv"

# 3. Deploy the TV app to Cloudflare (you approve it in your browser)
Set-Location "$here\worker"
$secret = -join ((48..57) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
Write-Host ""
Write-Host "STEP 2: Approve Cloudflare access in the browser that opens." -ForegroundColor Yellow
npx --yes wrangler login
npx --yes wrangler deploy --var "CHANNELS_URL:https://raw.githubusercontent.com/$login/liztv/main/public/channels.json" --var "PROXY_SECRET:$secret" 2>&1 | Tee-Object -FilePath "$here\deploy-log.txt"

Write-Host ""
Write-Host "==============================================" -ForegroundColor Green
Write-Host "  Done! Channel checker: https://github.com/$login/liztv/actions" -ForegroundColor Green
Write-Host "  TV app address is in deploy-log.txt (ends in workers.dev)" -ForegroundColor Green
Write-Host "==============================================" -ForegroundColor Green
"$login" | Out-File "$here\github-user.txt" -Encoding ascii
Stop-Transcript | Out-Null
Read-Host "Press Enter to close"
