import { spawnSync } from "node:child_process";
import { win32 } from "node:path";

// WT_SESSION and WT_PROFILE_ID predate SIXEL. Inspect only the CLI's own
// launch chain, never unrelated processes or their arguments. Unknown wrappers
// and reused parent IDs are not sufficient evidence of the renderer.
const versionQuery = `$ErrorActionPreference='Stop'
$idToRead=__NODE_PID__
$childTime=$null
for ($i=0; $i -lt 12 -and $idToRead -gt 0; $i++) {
  $q=[System.Management.ManagementObjectSearcher]::new("SELECT ParentProcessId,Name,CreationDate,ExecutablePath FROM Win32_Process WHERE ProcessId=$idToRead")
  $p=@($q.Get())[0]
  if (!$p -or !$p.CreationDate){break}
  $created=[System.Management.ManagementDateTimeConverter]::ToDateTime($p.CreationDate).ToUniversalTime()
  if ($childTime -and $created -gt $childTime) {break}
  if ($p.Name -eq 'WindowsTerminal.exe') {
    $v=[Diagnostics.FileVersionInfo]::GetVersionInfo($p.ExecutablePath)
    if ($v.ProductName -in 'Windows Terminal','Windows Terminal Preview') {
      [Console]::WriteLine(('{0}.{1}.{2}.{3}' -f $v.FileMajorPart,$v.FileMinorPart,$v.FileBuildPart,$v.FilePrivatePart))
    }
    break
  }
  if ($p.Name -notin 'node.exe','cmd.exe','powershell.exe','pwsh.exe','nu.exe','bash.exe','sh.exe','zsh.exe','OpenConsole.exe') {break}
  $childTime=$created
  $idToRead=$p.ParentProcessId
}`;

export function supportsSixel(version: string): boolean {
  const parts = /^(\d{1,4})\.(\d{1,4})\.\d{1,5}\.\d{1,5}$/.exec(version.trim());
  return !!parts && (+parts[1] > 1 || (+parts[1] === 1 && +parts[2] >= 22));
}

export function detectWindowsSixel(): boolean {
  const root = process.env.SystemRoot;
  if (process.platform !== "win32" || !root || !/^[a-z]:\\/i.test(root)) return false;
  const system = win32.join(root, "System32");
  const ps = win32.join(system, "WindowsPowerShell", "v1.0");
  try {
    const result = spawnSync(win32.join(ps, "powershell.exe"), [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", versionQuery.replace("__NODE_PID__", String(process.pid)),
    ], {
      cwd:system, windowsHide:true, timeout:2200, maxBuffer:1024, encoding:"utf8",
      stdio:["ignore","pipe","ignore"],
      env:{SystemRoot:root, WINDIR:root, PATH:system, PSModulePath:win32.join(ps,"Modules")},
    });
    return !result.error && result.status === 0 && supportsSixel(result.stdout);
  } catch { return false; }
}
