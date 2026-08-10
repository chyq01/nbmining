# NBCOIN Linux VPS 自动签到 v0.3.0

这是专门用于 Ubuntu/Debian VPS 的无界面版本。程序使用 Playwright Chromium 自动登录 `https://nbposer.com/#/mining`、读取当前倒计时、到点等待 `Start` 并点击，不需要远程桌面保持连接。

## 工作方式

- 每个账号使用独立的持久化 Chromium 会话，Cookie 和登录状态不会串号。
- 读取正数倒计时后计算北京时间的下次执行时间，到点前不访问 NBCOIN。
- 到点后每 2 秒检查当前挖矿按钮，每 10 秒执行一次 Chromium 硬刷新，最多等待 10 分钟。
- 只有点击 `Start` 后读取到新的正数倒计时，才判定签到成功。成功通知会附带新倒计时和 Mining 页截图。
- 页面下方历史记录中的 `Mining Reward Completed` 不会再被当成当前签到状态。
- 三个账号顺序执行，只在账号之间等待 2 秒。
- 普通网络错误立即重试两次，仍失败则默认 30 分钟后重试。
- 登录失效、验证码、页面无法识别等问题会保存截图并通过 Telegram 通知。
- VPS 重启后由 `systemd` 自动恢复服务和已保存的下次执行时间。

支持 Ubuntu 22.04/24.04、Debian 12/13，以及 x64、arm64 VPS。

推荐给 NBCOIN 专用 VPS 的最低配置是 `1核/1GB/30GB`，更稳的配置是 `2核/1GB/30GB`。1GB 内存机器必须配置 swap，安装脚本会自动创建 `2GB swapfile`。

## 一键安装

使用 `root` 或具有 `sudo` 权限的账号执行：

```sh
git clone https://github.com/chyq01/nbmining.git
cd nbmining
sudo bash vps/install-vps.sh
```

安装脚本会安装 Node.js、Playwright Chromium 和系统依赖，自动创建 swap，编译程序并创建 `nbcoin-vps` 服务。
所有 VPS 命令都固定使用项目内安装的 Chromium，避免手动执行时错误访问 `/root/.cache/ms-playwright`。

## 配置三个账号

编辑账号配置：

```sh
sudo nano /opt/nbcoin-auto-miner/vps/accounts.json
```

示例文件已经准备了 `account-1`、`account-2`、`account-3`。只需要修改每个账号的 `label` 和 `username`，不要把密码写进这个 JSON。

编辑密码、监控密码和 Telegram 配置：

```sh
sudo nano /opt/nbcoin-auto-miner/vps/nbcoin.env
```

```bash
NBCOIN_PASSWORD_1="第一个账号密码"
NBCOIN_PASSWORD_2="第二个账号密码"
NBCOIN_PASSWORD_3="第三个账号密码"
NBCOIN_MONITOR_PASSWORD="监控面板密码"
NBCOIN_TELEGRAM_BOT_TOKEN="Telegram Bot Token"
NBCOIN_TELEGRAM_CHAT_ID="Telegram Chat ID"
```

`vps/nbcoin.env`、账号运行配置、Cookie、日志和截图均已被 `.gitignore` 排除，不会上传到 GitHub。安装脚本会把账号配置和密码文件权限设置为 `600`。

## 自检和首次运行

```sh
cd /opt/nbcoin-auto-miner
set -a
. ./vps/nbcoin.env
set +a
npm run vps:doctor
npm run vps:once
```

`vps:doctor` 会检查 Node.js、Chromium、账号密码变量、数据目录、监控密码和 Telegram 配置。`vps:once` 会依次登录三个账号，读取倒计时并保存下次执行时间。

确认三个账号都能读到倒计时后启动常驻服务：

```sh
sudo systemctl enable --now nbcoin-vps
sudo journalctl -u nbcoin-vps -f
```

常用命令：

```sh
sudo systemctl status nbcoin-vps
sudo systemctl restart nbcoin-vps
sudo systemctl stop nbcoin-vps
sudo journalctl -u nbcoin-vps -n 100 --no-pager
```

## 网页监控面板

配置了 `NBCOIN_MONITOR_PASSWORD` 后，可以在手机或电脑打开：

```text
http://你的VPS-IP:8787
```

面板每 5 秒刷新一次，显示软件版本、三个账号状态、实时剩余、下次执行时间、最近日志和异常截图。打开监控面板只读取 VPS 本地状态，不会访问 NBCOIN，也不会让账号退出。
面板也会显示内存、swap 和磁盘余量，便于判断 1GB VPS 是否稳定。

如果没有配置监控密码，程序会自动只监听 `127.0.0.1`，不会把面板直接暴露到公网。使用 `ufw` 时可按需放行：

```sh
sudo ufw allow 8787/tcp
```

## Telegram 通知与远程控制

配置 Token 和 Chat ID 后，程序会推送签到成功以及登录失效、验证码、识别失败、等待 `Start` 超时等异常。签到成功通知包含账号、成功时间、新倒计时、下次执行时间和成功截图。测试通知：

```sh
cd /opt/nbcoin-auto-miner
set -a
. ./vps/nbcoin.env
set +a
npm run vps:test-telegram
```

机器人只处理 `NBCOIN_TELEGRAM_CHAT_ID` 对应聊天发送的命令。浏览器任务会排队执行，同一时间只运行一个账号。

```text
/status                 查看三个账号状态、剩余时间和下次执行时间
/refresh account-1      只刷新指定账号的网页时间，不点击 Start
/refreshall             依次刷新全部已启用账号
/check account-1        检测页面、登录、倒计时和按钮状态
/run account-1          立即检查指定账号，出现 Start 时点击
/runall                 依次立即执行全部已启用账号
/relogin account-1      申请清除指定账号 Cookie 并重新登录
/pause account-1        暂停指定账号
/resume account-1       恢复指定账号
/pauseall               申请暂停全部账号
/resumeall              恢复全部账号
/logs                   查看最近 20 行日志
/help                   查看命令说明
```

`/relogin` 和 `/pauseall` 会要求在 2 分钟内发送机器人给出的 `/confirm ...` 指令。指令参数可使用 `account-1`、`account-2`、`account-3`、账号备注名或邮箱。

## 数据保存位置

```text
/opt/nbcoin-auto-miner/vps/accounts.json
/opt/nbcoin-auto-miner/vps/nbcoin.env
/opt/nbcoin-auto-miner/vps/vps-data/sessions/<账号ID>/
/opt/nbcoin-auto-miner/vps/vps-data/logs/nbcoin-vps.log
/opt/nbcoin-auto-miner/vps/vps-data/screenshots/
```

不要删除 `sessions` 目录，否则对应账号的 Cookie 和登录状态会丢失。
程序会自动清理旧日志和异常截图，默认保留最近 `3000` 行日志、最近 `30` 张截图或 `14` 天内截图。

## 更新

安装脚本会创建更新命令：

```sh
sudo nbcoin-update
```

它会拉取最新代码、更新依赖和 Chromium、重新编译并重启服务，不会删除账号、密码或会话缓存。

## 安全说明

NBCOIN 当前使用的 HTTPS 证书可能过期。VPS 自动化固定只进入 `nbposer.com`，并在读取页面后检查最终域名；但 Playwright 的证书忽略是浏览器上下文级别，因此不要复用这个浏览器进程访问其他网站。
