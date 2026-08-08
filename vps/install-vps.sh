#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/nbcoin-auto-miner}"
REPO_URL="${REPO_URL:-https://github.com/chyq01/nbmining.git}"
SERVICE_NAME="${SERVICE_NAME:-nbcoin-vps}"
NODE_MAJOR="${NODE_MAJOR:-20}"
SWAP_SIZE_GB="${SWAP_SIZE_GB:-2}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "请用 root 运行：sudo bash vps/install-vps.sh"
  exit 1
fi

echo "==> 安装系统依赖"
apt-get update
apt-get install -y curl ca-certificates git

ensure_swap() {
  local swap_total_kb
  swap_total_kb="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  if [[ "${swap_total_kb:-0}" -ge 1048576 ]]; then
    echo "==> Swap 已存在，跳过创建"
    return
  fi

  echo "==> 创建 ${SWAP_SIZE_GB}GB swapfile，适配 1GB 内存 VPS"
  if [[ -f /swapfile ]]; then
    swapoff /swapfile 2>/dev/null || true
    rm -f /swapfile
  fi
  fallocate -l "${SWAP_SIZE_GB}G" /swapfile || dd if=/dev/zero of=/swapfile bs=1M count="$((SWAP_SIZE_GB * 1024))" status=progress
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  if ! grep -qE '^\s*/swapfile\s+' /etc/fstab; then
    echo '/swapfile none swap sw 0 0' >>/etc/fstab
  fi
}

ensure_swap

if ! command -v node >/dev/null 2>&1 || [[ "$(node -v | sed 's/^v//' | cut -d. -f1)" -lt "$NODE_MAJOR" ]]; then
  echo "==> 安装 Node.js ${NODE_MAJOR}"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi

echo "==> 拉取项目到 ${APP_DIR}"
if [[ -d "$APP_DIR/.git" ]]; then
  git -C "$APP_DIR" pull --ff-only
else
  rm -rf "$APP_DIR"
  git clone "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"

echo "==> 安装 npm 依赖"
npm install --registry=https://registry.npmmirror.com

echo "==> 安装 Chromium 运行环境"
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install --with-deps chromium

if [[ ! -f vps/accounts.json ]]; then
  cp vps/accounts.example.json vps/accounts.json
  chmod 600 vps/accounts.json
  echo "==> 已生成 vps/accounts.json，请填入账号并设置密码环境变量"
fi

echo "==> 构建项目"
npm run build

echo "==> 安装更新命令 nbcoin-update"
install -m 755 vps/update-vps.sh /usr/local/bin/nbcoin-update

cat >/etc/systemd/system/${SERVICE_NAME}.service <<SERVICE
[Unit]
Description=NBCOIN VPS Auto Miner
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=-${APP_DIR}/vps/nbcoin.env
Environment=NODE_ENV=production
Environment=PLAYWRIGHT_BROWSERS_PATH=0
ExecStart=/usr/bin/node ${APP_DIR}/dist/src/vps/cli.js
Restart=always
RestartSec=10
TimeoutStopSec=30
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=${APP_DIR}/vps

[Install]
WantedBy=multi-user.target
SERVICE

if [[ ! -f vps/nbcoin.env ]]; then
  cat >vps/nbcoin.env <<'ENV'
# 填写后不要把此文件上传到 GitHub。特殊字符密码建议用双引号包住。
NBCOIN_PASSWORD_1=
NBCOIN_PASSWORD_2=
NBCOIN_PASSWORD_3=
NBCOIN_MONITOR_PASSWORD=
NBCOIN_TELEGRAM_BOT_TOKEN=
NBCOIN_TELEGRAM_CHAT_ID=
ENV
fi
chmod 600 vps/nbcoin.env vps/accounts.json

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"

echo
echo "安装完成。下一步："
echo "1. 编辑 ${APP_DIR}/vps/accounts.json"
echo "2. 编辑 ${APP_DIR}/vps/nbcoin.env"
echo "3. 启动服务：systemctl start ${SERVICE_NAME}"
echo "4. 查看日志：journalctl -u ${SERVICE_NAME} -f"
echo "5. 监控面板：http://你的VPS-IP:8787"
echo "6. 以后更新：sudo nbcoin-update"
echo "7. 启动前自检：cd ${APP_DIR} && set -a && . ./vps/nbcoin.env && set +a && npm run vps:doctor"
