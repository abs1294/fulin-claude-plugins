param([Parameter(Mandatory = $true)][string]$Root, [long]$By = [long]::MaxValue)
# Ends processes and everything they started, without asking WMI (lib/endtree.js): the list is the system's own (Toolhelp).
# Root: number[:from[:left]],... - when it was begun and, for one that is gone already, when it left. By: when this was asked for (all
# ms since 1970).
# A process keeps the number of the one that started it for good, and a number is given out again once its process is gone and nobody
# holds it. The board holds what it started until it is told that it left: so a Root without left was still the one meant at By, and
# one with its number begun after By is another. One with left is never ended itself. Of a Root that is gone, what it started: what
# bears its number and began while it ran (from its from to its left, or to By) - from not known: none.
# One counts as started by another only when it is not older than it.
# Exit 0: all that were found have ended. (Not found: what a Root that was gone before it was looked for began after By.)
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
# Held from the moment it is found until all is over: its number stays its own, and what it started is still asked for should it leave by itself
$held = @{}
function Add-Held([uint32]$Id, [long]$At) {
  $h = [Board.Proc]::OpenProcess(0x101001, $false, $Id); if ($h -eq [IntPtr]::Zero) { return }   # end it, wait for it, ask of it
  $m = 0L; $e = 0L; $k = 0L; $u = 0L
  if ([Board.Proc]::GetProcessTimes($h, [ref]$m, [ref]$e, [ref]$k, [ref]$u) -and $m -eq $At) { $script:held[$Id] = $h } else { [void][Board.Proc]::CloseHandle($h) }
}
$kids = @{}; $here = @{}
function Read-List {
  $script:kids = @{}; $script:here = @{}
  $snap = [Board.Proc]::CreateToolhelp32Snapshot(2, 0); if ($snap -eq [IntPtr]-1) { return $false }
  $x = New-Object Board.Proc+Entry; $x.size = [Runtime.InteropServices.Marshal]::SizeOf($x)
  $ok = [Board.Proc]::Process32FirstW($snap, [ref]$x)
  if ($ok) { do { $script:here[$x.pid] = 1; if (!$script:kids.ContainsKey($x.parent)) { $script:kids[$x.parent] = @() }; $script:kids[$x.parent] += $x.pid } while ([Board.Proc]::Process32NextW($snap, [ref]$x)) }
  [void][Board.Proc]::CloseHandle($snap); $ok
}
if (!(Read-List)) { exit 1 }
$left = 0; $end = [Collections.Generic.List[uint32]]::new(); $made = @{}
$ms = { param($m) ($m - 116444736000000000) / 10000 }; $gone = @{}
foreach ($r in $Root.Split(',')) {
  $w = $r.Split(':'); $n = [uint32]$w[0]; if ($made.ContainsKey($n)) { continue }
  $m = Get-Made $n   # (one that ended can still be asked while the board holds it)
  if ($w.Count -lt 3 -and !$m -and $here.ContainsKey($n)) { $left++; continue }
  if ($w.Count -lt 3 -and $m -and (& $ms $m) -le $By) { $made[$n] = $m; $end.Add($n); Add-Held $n $m }
  elseif ($w.Count -gt 1) { $made[$n] = [long]$w[1] * 10000 + 116444736000000000; $gone[$n] = $By; if ($w.Count -gt 2) { $gone[$n] = [long]$w[2] }; $end.Add($n) }
}
for ($i = 0; $i -lt $end.Count; $i++) {
  foreach ($c in @($kids[$end[$i]])) {
    if (!$c -or $made.ContainsKey($c) -or $c -eq $PID) { continue }
    $m = Get-Made $c
    if ($m -and $m -ge $made[$end[$i]] -and !($gone.ContainsKey($end[$i]) -and (& $ms $m) -gt $gone[$end[$i]])) { $made[$c] = $m; $end.Add($c); Add-Held $c $m }
  }
}
# What one of them started between the list and its own end is not on that list: so a new one is taken after each round, until it has
# nothing more. Those ended stay held until then: their numbers are nobody else's meanwhile.
$from = 0
for ($round = 0; $from -lt $end.Count; $round++) {
  if ($round -ge 20) { $left++; break }
  $now = @()   # all of them told to end first, then waited for: one at a time took 0.1 s each
  for (; $from -lt $end.Count; $from++) {
    $p = $end[$from]; if ($gone.ContainsKey($p)) { continue }
    if (!$held.ContainsKey($p)) { if ((Get-Made $p) -eq $made[$p]) { $left++ }; continue }
    $now += $held[$p]; [void][Board.Proc]::TerminateProcess($held[$p], 1)
  }
  foreach ($h in $now) { if ([Board.Proc]::WaitForSingleObject($h, 2000)) { $left++ } }
  if (!(Read-List)) { $left++; break }
  foreach ($p in @($held.Keys)) {
    foreach ($c in @($kids[$p])) {
      if (!$c -or $made.ContainsKey($c) -or $c -eq $PID) { continue }
      $m = Get-Made $c; if ($m -and $m -ge $made[$p]) { $made[$c] = $m; $end.Add($c); Add-Held $c $m }
    }
  }
}
foreach ($h in $held.Values) { [void][Board.Proc]::CloseHandle($h) }
if ($left) { exit 1 }
