# ============================================================================
# Sixteen网盘 Pro — Windows 傻瓜式一键部署脚本
# 使用方法：右键此文件 →「使用 PowerShell 运行」，或在目录内执行 .\deploy.ps1
# ============================================================================
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "   Sixteen网盘 Pro · 一键部署到 Cloudflare" -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan

# 1. 检查 Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "`n[提示] 未检测到 Node.js，尝试通过 winget 自动安装 Node.js LTS..." -ForegroundColor Yellow
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
  } else {
    Write-Host "[错误] 请先安装 Node.js (https://nodejs.org/) 后重新运行本脚本。" -ForegroundColor Red
    Read-Host "按回车退出"
    exit 1
  }
}

# 2. 安装依赖
Write-Host "`n[1/5] 安装项目依赖..." -ForegroundColor Green
npm install

# 3. Cloudflare 浏览器授权登录
Write-Host "`n[2/5] 检查 Cloudflare 登录状态..." -ForegroundColor Green
$loggedIn = $true
try { npx wrangler whoami | Out-Null } catch { $loggedIn = $false }
if (-not $loggedIn) {
  Write-Host "即将打开浏览器授权 Cloudflare，请在弹出的网页中点击 Allow..." -ForegroundColor Yellow
  npx wrangler login
}

# 4. 自动建 D1 + 建 R2 + 回填 wrangler.jsonc + 初始化表结构
Write-Host "`n[3/5] 初始化 D1 数据库与 R2 存储桶..." -ForegroundColor Green
npm run setup

# 5. 自动生成高强度随机 SESSION_SECRET 并写入 Cloudflare Secrets
Write-Host "`n[4/5] 自动生成并写入加密密钥 SESSION_SECRET..." -ForegroundColor Green
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$secret = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
$secret | npx wrangler secret put SESSION_SECRET

# 6. 部署上线
Write-Host "`n[5/5] 正在部署到 Cloudflare Workers..." -ForegroundColor Green
npx wrangler deploy

Write-Host "`n=========================================" -ForegroundColor Green
Write-Host " 🎉 部署成功！" -ForegroundColor Green
Write-Host " 默认管理员账号: admin" -ForegroundColor Yellow
Write-Host " 默认管理员密码: admin" -ForegroundColor Yellow
Write-Host " 登录后请立即在「账号与设置」中修改密码！" -ForegroundColor Yellow
Write-Host "=========================================" -ForegroundColor Green
Read-Host "按回车退出"
