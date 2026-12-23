// AI Hub memory guard: places agent process trees into Windows Job Objects with commit limits.
// Protocol (stdin, one command per line):
//   assign <key> <pid> <processLimitMB> <jobLimitMB>   create job <key> on first use, add pid
//   kill <key> <pid>                                   terminate pid only if it belongs to job <key>
//   stats                                              per-job memory usage + machine memory
// Output (stdout): one JSON object per line. Exits when stdin closes; jobs keep their limits
// while their processes live (no KILL_ON_JOB_CLOSE, so agent work survives a server restart).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class JobGuard
{
    const int JobObjectBasicProcessIdList = 3;
    const int JobObjectAssociateCompletionPortInformation = 7;
    const int JobObjectExtendedLimitInformation = 9;
    const uint JOB_OBJECT_LIMIT_PROCESS_MEMORY = 0x100;
    const uint JOB_OBJECT_LIMIT_JOB_MEMORY = 0x200;
    const uint PROCESS_SET_QUOTA = 0x0100, PROCESS_TERMINATE = 0x0001, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, PROCESS_VM_READ = 0x0010;

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimit { public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass; }
    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters { public ulong a, b, c, d, e, f; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimit { public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed; }
    [StructLayout(LayoutKind.Sequential)]
    struct CompletionPortInfo { public IntPtr CompletionKey; public IntPtr CompletionPort; }
    [StructLayout(LayoutKind.Sequential)]
    struct MemCounters { public uint cb; public uint PageFaultCount; public UIntPtr PeakWorkingSetSize; public UIntPtr WorkingSetSize; public UIntPtr QuotaPeakPagedPoolUsage; public UIntPtr QuotaPagedPoolUsage; public UIntPtr QuotaPeakNonPagedPoolUsage; public UIntPtr QuotaNonPagedPoolUsage; public UIntPtr PagefileUsage; public UIntPtr PeakPagefileUsage; public UIntPtr PrivateUsage; }
    [StructLayout(LayoutKind.Sequential)]
    struct MemStatus { public uint dwLength; public uint dwMemoryLoad; public ulong ullTotalPhys; public ulong ullAvailPhys; public ulong ullTotalPageFile; public ulong ullAvailPageFile; public ulong ullTotalVirtual; public ulong ullAvailVirtual; public ulong ullAvailExtendedVirtual; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int cls, IntPtr info, uint len);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int cls, IntPtr info, uint len, IntPtr ret);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr h, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateIoCompletionPort(IntPtr file, IntPtr port, UIntPtr key, uint threads);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetQueuedCompletionStatus(IntPtr port, out uint msg, out UIntPtr key, out IntPtr overlapped, uint ms);
    [DllImport("psapi.dll", SetLastError = true)] static extern bool GetProcessMemoryInfo(IntPtr h, ref MemCounters c, uint cb);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool GlobalMemoryStatusEx(ref MemStatus m);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);

    static readonly object Gate = new object();
    static readonly Dictionary<long, IntPtr> Jobs = new Dictionary<long, IntPtr>();
    static IntPtr Port;

    static void Emit(string json) { lock (Console.Out) { Console.Out.WriteLine(json); Console.Out.Flush(); } }
    static string Esc(string s) { return (s ?? "").Replace("\\", "\\\\").Replace("\"", "\\\""); }

    static string ProcName(uint pid)
    {
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return "";
        try { var sb = new StringBuilder(1024); uint n = 1024; return QueryFullProcessImageName(h, 0, sb, ref n) ? System.IO.Path.GetFileName(sb.ToString()) : ""; }
        finally { CloseHandle(h); }
    }

    static long PrivateMB(uint pid)
    {
        IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, false, pid);
        if (h == IntPtr.Zero) h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (h == IntPtr.Zero) return -1;
        try
        {
            var c = new MemCounters(); c.cb = (uint)Marshal.SizeOf(typeof(MemCounters));
            return GetProcessMemoryInfo(h, ref c, c.cb) ? (long)(c.PrivateUsage.ToUInt64() / 1048576UL) : -1;
        }
        finally { CloseHandle(h); }
    }

    static List<uint> JobPids(IntPtr job)
    {
        var list = new List<uint>();
        int cap = 2048, size = 8 + cap * IntPtr.Size;
        IntPtr buf = Marshal.AllocHGlobal(size);
        try
        {
            if (!QueryInformationJobObject(job, JobObjectBasicProcessIdList, buf, (uint)size, IntPtr.Zero)) return list;
            int n = Marshal.ReadInt32(buf, 4);
            for (int i = 0; i < n && i < cap; i++) list.Add((uint)Marshal.ReadIntPtr(buf, 8 + i * IntPtr.Size).ToInt64());
        }
        finally { Marshal.FreeHGlobal(buf); }
        return list;
    }

    static IntPtr CreateLimitedJob(long key, long procMB, long jobMB)
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Exception("CreateJobObject " + Marshal.GetLastWin32Error());
        var info = new ExtendedLimit();
        if (procMB > 0) { info.Basic.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY; info.ProcessMemoryLimit = new UIntPtr((ulong)procMB * 1048576UL); }
        if (jobMB > 0) { info.Basic.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY; info.JobMemoryLimit = new UIntPtr((ulong)jobMB * 1048576UL); }
        int len = Marshal.SizeOf(typeof(ExtendedLimit));
        IntPtr p = Marshal.AllocHGlobal(len);
        try
        {
            Marshal.StructureToPtr(info, p, false);
            if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, p, (uint)len)) throw new Exception("SetLimits " + Marshal.GetLastWin32Error());
            var cp = new CompletionPortInfo { CompletionKey = new IntPtr(key), CompletionPort = Port };
            int cpLen = Marshal.SizeOf(typeof(CompletionPortInfo));
            IntPtr q = Marshal.AllocHGlobal(cpLen);
            try { Marshal.StructureToPtr(cp, q, false); SetInformationJobObject(job, JobObjectAssociateCompletionPortInformation, q, (uint)cpLen); }
            finally { Marshal.FreeHGlobal(q); }
        }
        catch { CloseHandle(job); throw; }
        finally { Marshal.FreeHGlobal(p); }
        return job;
    }

    static void Assign(long key, uint pid, long procMB, long jobMB)
    {
        IntPtr job;
        lock (Gate)
        {
            if (!Jobs.TryGetValue(key, out job)) { job = CreateLimitedJob(key, procMB, jobMB); Jobs[key] = job; }
        }
        IntPtr h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid);
        if (h == IntPtr.Zero) throw new Exception("OpenProcess " + Marshal.GetLastWin32Error());
        try { if (!AssignProcessToJobObject(job, h)) throw new Exception("AssignProcessToJobObject " + Marshal.GetLastWin32Error()); }
        finally { CloseHandle(h); }
    }

    static void Kill(long key, uint pid)
    {
        IntPtr job;
        lock (Gate) { if (!Jobs.TryGetValue(key, out job)) throw new Exception("unknown job"); }
        if (!JobPids(job).Contains(pid)) throw new Exception("pid not in job");
        IntPtr h = OpenProcess(PROCESS_TERMINATE, false, pid);
        if (h == IntPtr.Zero) throw new Exception("OpenProcess " + Marshal.GetLastWin32Error());
        try { if (!TerminateProcess(h, 0xC0000017)) throw new Exception("TerminateProcess " + Marshal.GetLastWin32Error()); }
        finally { CloseHandle(h); }
    }

    static string Stats()
    {
        var m = new MemStatus(); m.dwLength = (uint)Marshal.SizeOf(typeof(MemStatus)); GlobalMemoryStatusEx(ref m);
        var sb = new StringBuilder();
        sb.Append("{\"t\":\"stats\",\"totalMB\":").Append(m.ullTotalPhys / 1048576UL).Append(",\"freeMB\":").Append(m.ullAvailPhys / 1048576UL)
          .Append(",\"commitTotalMB\":").Append(m.ullTotalPageFile / 1048576UL).Append(",\"commitFreeMB\":").Append(m.ullAvailPageFile / 1048576UL).Append(",\"jobs\":[");
        KeyValuePair<long, IntPtr>[] jobs;
        lock (Gate) { jobs = new List<KeyValuePair<long, IntPtr>>(Jobs).ToArray(); }
        bool first = true;
        foreach (var kv in jobs)
        {
            long total = 0, topMb = -1; uint topPid = 0; var pids = JobPids(kv.Value);
            foreach (var pid in pids) { long mb = PrivateMB(pid); if (mb > 0) total += mb; if (mb > topMb) { topMb = mb; topPid = pid; } }
            if (!first) sb.Append(','); first = false;
            sb.Append("{\"key\":").Append(kv.Key).Append(",\"procs\":").Append(pids.Count).Append(",\"privMB\":").Append(total)
              .Append(",\"topPid\":").Append(topPid).Append(",\"topMB\":").Append(topMb).Append(",\"topName\":\"").Append(Esc(topPid > 0 ? ProcName(topPid) : "")).Append("\"}");
        }
        return sb.Append("]}").ToString();
    }

    static void PumpEvents()
    {
        while (true)
        {
            uint msg; UIntPtr key; IntPtr ov;
            if (!GetQueuedCompletionStatus(Port, out msg, out key, out ov, 0xFFFFFFFF)) continue;
            long k = (long)key.ToUInt64(); uint pid = (uint)ov.ToInt64();
            if (msg == 9 || msg == 10)
            {
                Emit("{\"t\":\"limit\",\"key\":" + k + ",\"pid\":" + pid + ",\"kind\":\"" + (msg == 9 ? "process" : "job") + "\",\"name\":\"" + Esc(ProcName(pid)) + "\",\"privMB\":" + PrivateMB(pid) + "}");
            }
            else if (msg == 4)
            {
                lock (Gate) { IntPtr job; if (Jobs.TryGetValue(k, out job)) { CloseHandle(job); Jobs.Remove(k); } }
                Emit("{\"t\":\"empty\",\"key\":" + k + "}");
            }
        }
    }

    static int Main()
    {
        Port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
        if (Port == IntPtr.Zero) { Emit("{\"t\":\"fatal\",\"error\":\"CreateIoCompletionPort\"}"); return 1; }
        var t = new Thread(PumpEvents); t.IsBackground = true; t.Start();
        Emit("{\"t\":\"ready\",\"pid\":" + Process.GetCurrentProcess().Id + ",\"bits\":" + (IntPtr.Size * 8) + "}");
        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            var a = line.Trim().Split(' ');
            string id = a.Length > 1 ? a[1] : "0";
            try
            {
                if (a[0] == "assign" && a.Length >= 5) { Assign(long.Parse(a[1]), uint.Parse(a[2]), long.Parse(a[3]), long.Parse(a[4])); Emit("{\"t\":\"assigned\",\"key\":" + a[1] + ",\"pid\":" + a[2] + "}"); }
                else if (a[0] == "kill" && a.Length >= 3) { Kill(long.Parse(a[1]), uint.Parse(a[2])); Emit("{\"t\":\"killed\",\"key\":" + a[1] + ",\"pid\":" + a[2] + "}"); }
                else if (a[0] == "stats") Emit(Stats());
                else if (a[0].Length > 0) Emit("{\"t\":\"error\",\"cmd\":\"" + Esc(a[0]) + "\",\"error\":\"bad command\"}");
            }
            catch (Exception e)
            {
                Emit("{\"t\":\"error\",\"cmd\":\"" + Esc(a[0]) + "\",\"key\":\"" + Esc(id) + "\",\"pid\":\"" + Esc(a.Length > 2 ? a[2] : "") + "\",\"error\":\"" + Esc(e.Message) + "\"}");
            }
        }
        return 0;
    }
}
