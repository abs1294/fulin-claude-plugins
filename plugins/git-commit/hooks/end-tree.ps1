param([Parameter(Mandatory = $true)][int]$Root)
# Ends a process and everything it started, without asking WMI (close-codex-broker.js stopTree): the list is the system's own (Toolhelp).
# A process keeps the number of the one that started it for good, and a number is used again once its process is gone: so one
# counts as started by another only when it is not older than it. Exit 0: all it had
# running when the list was taken has ended. Exit 3: it was gone already, or some of it could not be ended. Anything else: the list was not had.
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Board -Name Proc -MemberDefinition @'
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Entry { public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe; }
[DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32FirstW(IntPtr h, ref Entry e);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32NextW(IntPtr h, ref Entry e);
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
[DllImport("kernel32.dll")] public static extern bool GetProcessTimes(IntPtr h, out long made, out long ended, out long kernel, out long user);
[DllImport("kernel32.dll")] public static extern bool TerminateProcess(IntPtr h, uint code);
[DllImport("kernel32.dll")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
'@
function Get-Made([uint32]$Id) {
  $h = [Board.Proc]::OpenProcess(0x1000, $false, $Id); if ($h -eq [IntPtr]::Zero) { return 0 }
  $made = 0L; $e = 0L; $k = 0L; $u = 0L
  $ok = [Board.Proc]::GetProcessTimes($h, [ref]$made, [ref]$e, [ref]$k, [ref]$u); [void][Board.Proc]::CloseHandle($h)
  if ($ok) { $made } else { 0 }
}
$began = Get-Made $Root
if (!$began) { exit 3 }
$snap = [Board.Proc]::CreateToolhelp32Snapshot(2, 0); if ($snap -eq [IntPtr]-1) { exit 1 }
$by = @{}
$x = New-Object Board.Proc+Entry; $x.size = [Runtime.InteropServices.Marshal]::SizeOf($x)
if (![Board.Proc]::Process32FirstW($snap, [ref]$x)) { exit 1 }
do { if (!$by.ContainsKey($x.parent)) { $by[$x.parent] = @() }; $by[$x.parent] += $x.pid } while ([Board.Proc]::Process32NextW($snap, [ref]$x))
[void][Board.Proc]::CloseHandle($snap)
$taken = [DateTime]::UtcNow.ToFileTimeUtc()   # one begun after the list was made is not the one in it: its number was used again
$end = [Collections.Generic.List[uint32]]::new(); $end.Add([uint32]$Root); $made = @{ [uint32]$Root = $began }
for ($i = 0; $i -lt $end.Count; $i++) {
  foreach ($c in @($by[$end[$i]])) {
    if (!$c -or $made.ContainsKey($c) -or $c -eq $PID) { continue }
    $m = Get-Made $c
    if ($m -and $m -ge $made[$end[$i]] -and $m -le $taken) { $made[$c] = $m; $end.Add($c) }
  }
}
$left = 0
foreach ($p in $end) {
  $h = [Board.Proc]::OpenProcess(0x101001, $false, $p)   # end it, wait for it, ask of it
  if ($h -eq [IntPtr]::Zero) { if ((Get-Made $p) -eq $made[$p]) { $left++ }; continue }
  $m = 0L; $e = 0L; $k = 0L; $u = 0L
  if ([Board.Proc]::GetProcessTimes($h, [ref]$m, [ref]$e, [ref]$k, [ref]$u) -and $m -eq $made[$p]) { [void][Board.Proc]::TerminateProcess($h, 1); if ([Board.Proc]::WaitForSingleObject($h, 2000)) { $left++ } }
  [void][Board.Proc]::CloseHandle($h)
}
if ($left) { exit 3 }
