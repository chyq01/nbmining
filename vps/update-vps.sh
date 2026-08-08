#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/nbcoin-auto-miner}"
SERVICE_NAME="${SERVICE_NAME:-nbcoin-vps}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "请用 root 运行：sudo nbcoin-update"
  exit 1
fi

cd "$APP_DIR"

echo "==> 拉取最新代码"
git pull --ff-only

echo "==> 安装或更新 npm 依赖"
npm install --registry=https://registry.npmmirror.com

echo "==> 检查 Chromium 版本"
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium

echo "==> 构建项目"
npm run build

echo "==> 重启服务"
systemctl restart "$SERVICE_NAME"

echo "==> 当前服务状态"
systemctl status "$SERVICE_NAME" --no-pager --lines=20
