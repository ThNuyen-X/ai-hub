// Mở dashboard/API 9Router trên VPS tại cổng 39997 của máy này, đi qua SSH.
// Chỉ nhận kết nối từ chính máy này hoặc qua Tailscale (100.64.0.0/10).
const net = require("node:net");
const { spawn } = require("node:child_process");

const envPort = parseInt(process.env.ROUTER_TUNNEL_PORT || "", 10);
const PORT = envPort > 1024 && envPort < 65536 ? envPort : 39997;
const SSH_PORT = PORT - 1; // đầu hầm SSH, chỉ nghe loopback
// Chỉ nhận alias/hostname hợp lệ: chặn giá trị bắt đầu bằng "-" bị ssh hiểu thành tùy chọn (vd. -oProxyCommand).
const envHost = String(process.env.ROUTER_TUNNEL_SSH_HOST || "").trim();
const SSH_HOST = /^[A-Za-z0-9._@-]{1,253}$/.test(envHost) && !envHost.startsWith("-") ? envHost : "taleverse-vps";
const REMOTE = "127.0.0.1:20128";
const RETRY_MS = 10000;

let ssh = null;
let proxy = null;
let timer = null;
let lastError = "";

function isAllowed(address = "") {
  const ip = address.replace(/^::ffff:/, "");
  if (ip === "127.0.0.1") return true;
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

function connectSsh() {
  let stderr = "";
  ssh = spawn("ssh", [
    "-N", "-T",
    "-o", "BatchMode=yes",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ConnectTimeout=10",
    "-o", "ServerAliveInterval=15",
    "-o", "ServerAliveCountMax=3",
    "-L", `127.0.0.1:${SSH_PORT}:${REMOTE}`,
    "--", SSH_HOST
  ], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  ssh.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-500); });
  ssh.on("error", (err) => { stderr = err.message; });
  ssh.on("close", (code) => {
    ssh = null;
    if (!proxy) return;
    const message = stderr.trim() || `ssh thoát với mã ${code}`;
    if (message !== lastError) console.warn(`[9ROUTER TUNNEL] ${message} (thử lại mỗi ${RETRY_MS / 1000}s)`);
    lastError = message;
    timer = setTimeout(connectSsh, RETRY_MS);
  });
}

function start() {
  if (proxy) return;
  proxy = net.createServer((client) => {
    // localAddress là địa chỉ máy này mà bên gọi đã dùng: loopback hoặc IP Tailscale.
    if (!isAllowed(client.localAddress) || !isAllowed(client.remoteAddress)) return client.destroy();
    const upstream = net.connect(SSH_PORT, "127.0.0.1");
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  proxy.on("error", (err) => {
    console.warn(`[9ROUTER TUNNEL] Không mở được cổng ${PORT}: ${err.message}`);
    stop();
  });
  proxy.listen(PORT, "0.0.0.0", () => {
    console.log(`- 9Router (SSH) : http://127.0.0.1:${PORT}/dashboard`);
    connectSsh();
  });
}

function stop() {
  clearTimeout(timer);
  if (proxy) proxy.close();
  proxy = null;
  if (ssh) ssh.kill();
}

module.exports = { start, stop, isAllowed };
