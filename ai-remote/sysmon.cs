// Bo Tot Remote - system presence monitor.
// Long-running helper spawned by server.cjs. Listens to Windows power/session events
// (display on/off/dimmed, lock/unlock, lid, user presence, suspend/resume, AC/battery)
// and writes one compact JSON snapshot per line to stdout every 2s and on every change.
// Exits when stdin closes (parent daemon died), so it never lingers as an orphan.
// Build (done automatically by system-monitor.cjs):
//   csc /nologo /target:winexe /out:sysmon.exe /r:System.Windows.Forms.dll sysmon.cs
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class SysMon {
    const int WM_POWERBROADCAST = 0x0218;
    const int WM_WTSSESSION_CHANGE = 0x02B1;
    const int PBT_APMSUSPEND = 0x0004;
    const int PBT_APMRESUMESUSPEND = 0x0007;
    const int PBT_APMRESUMEAUTOMATIC = 0x0012;
    const int PBT_POWERSETTINGCHANGE = 0x8013;
    const int WTS_SESSION_LOCK = 0x7;
    const int WTS_SESSION_UNLOCK = 0x8;
    const int WTSSessionInfoEx = 25;

    static readonly Guid GUID_CONSOLE_DISPLAY_STATE = new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47");
    static readonly Guid GUID_LIDSWITCH_STATE_CHANGE = new Guid("BA3E0F4D-B817-4094-A2D1-D56379E6A0F3");
    static readonly Guid GUID_SESSION_USER_PRESENCE = new Guid("3C0F4548-C03F-4C4D-B9F2-237EDE686376");
    static readonly Guid GUID_POWER_SAVING_STATUS = new Guid("E00958C0-C213-4ACE-AC77-FECCED2EEEA5");

    [StructLayout(LayoutKind.Sequential)]
    struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [StructLayout(LayoutKind.Sequential)]
    struct SYSTEM_POWER_STATUS {
        public byte ACLineStatus; public byte BatteryFlag; public byte BatteryLifePercent; public byte SystemStatusFlag;
        public int BatteryLifeTime; public int BatteryFullLifeTime;
    }

    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS s);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr RegisterPowerSettingNotification(IntPtr h, ref Guid g, int flags);
    [DllImport("user32.dll", SetLastError = true)] static extern bool UnregisterPowerSettingNotification(IntPtr h);
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSRegisterSessionNotification(IntPtr h, int flags);
    [DllImport("wtsapi32.dll", SetLastError = true)] static extern bool WTSQuerySessionInformationW(IntPtr server, int sessionId, int infoClass, out IntPtr buffer, out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);

    // -1 = unknown. Timestamps are unix ms; 0 = no change observed since helper start.
    static int display = -1; static long displayAt;
    static int lid = -1; static long lidAt;
    static int presence = -1;
    static int saver = -1;
    static int locked = -1; static long lockedAt;
    static int sessionState = -1;
    static long suspendAt, resumeAt;
    static string last = "";
    static long lastEmit;
    static readonly object gate = new object();

    static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

    static void QuerySession() {
        IntPtr buf; int bytes;
        // WTSINFOEXW: DWORD Level, then 8-byte aligned union -> SessionId@8, SessionState@12, SessionFlags@16
        if (!WTSQuerySessionInformationW(IntPtr.Zero, -1, WTSSessionInfoEx, out buf, out bytes) || buf == IntPtr.Zero) return;
        try {
            if (bytes >= 20 && Marshal.ReadInt32(buf, 0) == 1) {
                sessionState = Marshal.ReadInt32(buf, 12);
                int flags = Marshal.ReadInt32(buf, 16); // 0 = locked, 1 = unlocked, -1 = unknown
                int value = flags == 0 ? 1 : flags == 1 ? 0 : -1;
                if (value != -1 && value != locked) { if (locked != -1) lockedAt = Now(); locked = value; }
            }
        } finally { WTSFreeMemory(buf); }
    }

    public static void OnPowerSetting(IntPtr lParam) {
        byte[] g = new byte[16];
        Marshal.Copy(lParam, g, 0, 16);
        Guid id = new Guid(g);
        int len = Marshal.ReadInt32(lParam, 16);
        int v = len >= 4 ? Marshal.ReadInt32(lParam, 20) : Marshal.ReadByte(lParam, 20);
        lock (gate) {
            if (id == GUID_CONSOLE_DISPLAY_STATE) { if (display != -1 && v != display) displayAt = Now(); display = v; }
            else if (id == GUID_LIDSWITCH_STATE_CHANGE) { if (lid != -1 && v != lid) lidAt = Now(); lid = v; }
            else if (id == GUID_SESSION_USER_PRESENCE) presence = v;
            else if (id == GUID_POWER_SAVING_STATUS) saver = v;
        }
    }

    public static void OnPowerEvent(int ev) {
        lock (gate) {
            if (ev == PBT_APMSUSPEND) suspendAt = Now();
            else if (ev == PBT_APMRESUMEAUTOMATIC || ev == PBT_APMRESUMESUSPEND) resumeAt = Now();
        }
    }

    public static void OnSession(int code) {
        lock (gate) {
            if (code == WTS_SESSION_LOCK && locked != 1) { lockedAt = Now(); locked = 1; }
            else if (code == WTS_SESSION_UNLOCK && locked != 0) { lockedAt = Now(); locked = 0; }
        }
    }

    public static void Emit(bool force) {
        lock (gate) {
            QuerySession();
            LASTINPUTINFO li = new LASTINPUTINFO(); li.cbSize = 8;
            long idleMs = GetLastInputInfo(ref li) ? (long)unchecked((uint)Environment.TickCount - li.dwTime) : -1;
            SYSTEM_POWER_STATUS ps;
            bool hasPs = GetSystemPowerStatus(out ps);
            // Build the state part without idle so idle-only drift does not count as a "change".
            StringBuilder sb = new StringBuilder(320);
            CultureInfo c = CultureInfo.InvariantCulture;
            sb.Append("\"display\":").Append(display.ToString(c));
            sb.Append(",\"displayAt\":").Append(displayAt.ToString(c));
            sb.Append(",\"locked\":").Append(locked.ToString(c));
            sb.Append(",\"lockedAt\":").Append(lockedAt.ToString(c));
            sb.Append(",\"sessionState\":").Append(sessionState.ToString(c));
            sb.Append(",\"lid\":").Append(lid.ToString(c));
            sb.Append(",\"lidAt\":").Append(lidAt.ToString(c));
            sb.Append(",\"presence\":").Append(presence.ToString(c));
            sb.Append(",\"saver\":").Append(saver.ToString(c));
            sb.Append(",\"ac\":").Append(hasPs ? ((int)ps.ACLineStatus).ToString(c) : "255");
            sb.Append(",\"battery\":").Append(hasPs ? ((int)ps.BatteryLifePercent).ToString(c) : "255");
            sb.Append(",\"batteryFlag\":").Append(hasPs ? ((int)ps.BatteryFlag).ToString(c) : "255");
            sb.Append(",\"batteryLifeSec\":").Append(hasPs ? ps.BatteryLifeTime.ToString(c) : "-1");
            sb.Append(",\"suspendAt\":").Append(suspendAt.ToString(c));
            sb.Append(",\"resumeAt\":").Append(resumeAt.ToString(c));
            string state = sb.ToString();
            long now = Now();
            if (!force && state == last && now - lastEmit < 1900) return;
            last = state; lastEmit = now;
            try {
                Console.Out.Write("{\"ts\":" + now.ToString(c) + ",\"idleMs\":" + idleMs.ToString(c) + "," + state + "}\n");
                Console.Out.Flush();
            } catch { Environment.Exit(0); }
        }
    }

    class EventWindow : NativeWindow {
        public EventWindow() { CreateHandle(new CreateParams()); }
        protected override void WndProc(ref Message m) {
            if (m.Msg == WM_POWERBROADCAST) {
                int ev = m.WParam.ToInt32();
                if (ev == PBT_POWERSETTINGCHANGE && m.LParam != IntPtr.Zero) OnPowerSetting(m.LParam);
                else OnPowerEvent(ev);
                Emit(false);
            } else if (m.Msg == WM_WTSSESSION_CHANGE) {
                OnSession(m.WParam.ToInt32());
                Emit(false);
            }
            base.WndProc(ref m);
        }
    }

    [STAThread]
    static void Main() {
        Thread watcher = new Thread(delegate () {
            try { while (Console.In.Read() != -1) { } } catch { }
            Environment.Exit(0);
        });
        watcher.IsBackground = true;
        watcher.Start();

        EventWindow w = new EventWindow();
        Guid[] guids = { GUID_CONSOLE_DISPLAY_STATE, GUID_LIDSWITCH_STATE_CHANGE, GUID_SESSION_USER_PRESENCE, GUID_POWER_SAVING_STATUS };
        IntPtr[] regs = new IntPtr[guids.Length];
        for (int i = 0; i < guids.Length; i++) { Guid g = guids[i]; regs[i] = RegisterPowerSettingNotification(w.Handle, ref g, 0); }
        WTSRegisterSessionNotification(w.Handle, 0);

        // Windows doi khi ngung gui su kien man hinh cho dang ky cu (helper chay lau).
        // Dang ky lai dinh ky: Windows gui ngay gia tri hien tai -> trang thai khong bi ket.
        int tick = 0;
        System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
        t.Interval = 2000;
        t.Tick += delegate {
            if (++tick % 2 == 0) {
                for (int i = 0; i < 3; i++) {
                    if (regs[i] != IntPtr.Zero) UnregisterPowerSettingNotification(regs[i]);
                    Guid g = guids[i];
                    regs[i] = RegisterPowerSettingNotification(w.Handle, ref g, 0);
                }
            }
            Emit(true);
        };
        t.Start();
        Emit(true);
        Application.Run();
    }
}
