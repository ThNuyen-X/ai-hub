# Bo Tot Remote Controller

Remote Windows control panel on port 39998 (next to AI Hub Web on 39999; it runs as a separate process because it starts/stops/restarts AI Hub). Override with `AI_REMOTE_PORT`. Intended for a trusted LAN or Tailscale network. Do not expose this service to the public Internet.

## Features
- Responsive phone/desktop interface and installable PWA on a secure origin.
- System uptime, battery/AC, memory, CPU load and system-drive usage.
- Presence: screen on/off/dimmed, locked, idle time, lid, last sleep/resume, battery saver. Provided by `sysmon.exe`, an event-driven helper that `system-monitor.cjs` compiles automatically from `sysmon.cs` with the built-in .NET Framework `csc.exe` (the exe is gitignored).
- Screen off, lock, shutdown and restart controls.
- Countdown scheduling and daily/one-time shutdown, sleep and hibernate schedules.
- Wake schedule for a sleeping or hibernating laptop.
- On-laptop countdown window (`countdown-popup.ps1`) with a Cancel button whenever shutdown, restart, sleep or hibernate is about to run, whether scheduled or sent from the phone.
- Optional wait for AI tasks before scheduled shutdown.
- Local uptime warning banner and optional automatic shutdown threshold.
- AI Hub controls and remote prompt runner.

Phone push notifications, ntfy, Telegram and notification SSE endpoints have been removed. The uptime warning is displayed only in the control panel.

## 9Router tunnel (port 39997)
The daemon also publishes the 9Router dashboard/API running on the VPS at `http://<this PC>:39997` through `ssh -N -L` (`router-tunnel.cjs`), for when the VPS is unreachable over Tailscale. Only connections from this PC or over Tailscale are accepted. It needs key-based SSH for the `taleverse-vps` host in `~/.ssh/config` (override with `ROUTER_TUNNEL_SSH_HOST`; port with `ROUTER_TUNNEL_PORT`, the port below it is used internally). SSH reconnects automatically.

## Run
- Foreground: `start-remote.bat`
- Background: `launch-remote.vbs`
- Startup registration: `install-startup.ps1`
- Remove startup registration: `uninstall-startup.ps1`

Configuration is stored in `remote-config.json`. Shutdown, Sleep, Hibernate and Restart schedules require the Remote daemon and Windows to be running.

## Wake schedule
The wake schedule registers a Windows Task Scheduler task named `BoTotRemoteWake` (`WakeToRun`, see `wake-task.ps1`). When it fires it runs `keep-awake.ps1`, which keeps the machine awake for 20 minutes.
- Works only from Sleep or Hibernate, on AC power, and needs hardware/BIOS RTC wake support. A machine that is fully shut down cannot be woken.
- Windows must allow wake timers on AC: `powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP RTCWAKE 1` then `powercfg /setactive SCHEME_CURRENT`.
- The panel shows a warning when the task cannot be created or wake timers are blocked.

## Verification
Run `node --check server.cjs` and `node test_mobile.cjs`.
