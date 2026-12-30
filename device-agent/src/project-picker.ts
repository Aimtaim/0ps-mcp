import childProcess from "node:child_process";
import { win32 } from "node:path";
import { validTeamFolder } from "./team-io.js";

// The native dialog supplies the path. No remote strings are passed to a command.
const title = "0ps · Projektordner wählen";
const macPicker = `try
  return POSIX path of (choose folder with prompt "${title}")
on error number -128
  return ""
end try`;
const windowsPicker = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$picker = [System.Windows.Forms.FolderBrowserDialog]::new()
$picker.Description = '${title}'
$picker.ShowNewFolderButton = $false
try {
  if ($picker.ShowDialog() -eq 'OK') { [Console]::WriteLine($picker.SelectedPath) }
} finally { $picker.Dispose() }`;

// Selection alone grants no access. The caller must revalidate before saving.
export async function chooseProjectDirectory(): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "HOME", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS",
    "LANG", "LC_ALL", "LC_CTYPE", "XDG_CURRENT_DESKTOP", "TMPDIR",
    "SystemRoot", "WINDIR", "USERPROFILE", "LOCALAPPDATA", "TEMP", "TMP",
  ]) if (process.env[key]) env[key] = process.env[key];

  let command: string, args: string[];
  const platform = process.platform;
  if (platform === "linux") {
    if (!env.DISPLAY && !env.WAYLAND_DISPLAY) throw new Error("NO_PICKER");
    env.GIO_USE_VFS = "local";
    command = "/usr/bin/zenity";
    args = ["--file-selection", "--directory", "--title=" + title, "--timeout=89"];
  } else if (platform === "darwin") {
    command = "/usr/bin/osascript";
    args = ["-e", macPicker];
  } else if (platform === "win32" && env.SystemRoot && /^[a-z]:\\/i.test(env.SystemRoot)) {
    command = win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", windowsPicker];
  } else {
    throw new Error("NO_PICKER");
  }

  const output = await new Promise<Buffer>((resolve, reject) => {
    childProcess.execFile(command, args, {
      env, timeout: 90_000, maxBuffer: 32768, killSignal: "SIGKILL", encoding: "buffer",
      shell: false, windowsHide: true,
    }, (error, stdout) => {
      if (!error) return resolve(stdout);
      const cancelled = error.killed || error.signal ||
        (platform === "linux" && (error.code === 1 || error.code === 5));
      reject(new Error(cancelled ? "CANCELLED" : "NO_PICKER"));
    });
  });

  let path: string;
  try {
    path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(output);
  } catch {
    throw new Error("FORBIDDEN");
  }
  // Strip the dialog terminator only. Trimming could select a different folder.
  path = path.replace(platform === "win32" ? /\r?\n$/ : /\n$/, "");
  if (!path) throw new Error("CANCELLED");
  if (platform === "darwin" && path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (platform === "win32" && !/^[a-z]:\\/i.test(path)) throw new Error("FORBIDDEN");
  if (!await validTeamFolder(path)) throw new Error("FORBIDDEN");
  return path;
}
