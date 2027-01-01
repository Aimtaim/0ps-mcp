# 0ps CLI guide

[Project overview and npm verification](../README.md) · [Permissions and data flow](../SECURITY.md) · [npm quick start](../device-agent/README.md) · [Deutsch](CLI.de.md)

This guide covers the agent in this checkout. You need Node.js 20 or later with npm. Use your own 0ps account for personal devices and team projects. Guests can receive support without an account.

[Connect a device](#connect-a-device) · [Manage access](#manage-access) · [Projects and teams](#projects-and-teams) · [Get support](#get-support) · [Watch activity](#watch-activity) · [Stop a command](#stop-a-command) · [Recover files](#recover-files) · [Update the agent](#update-the-agent) · [Terminal display](#terminal-display) · [Search source files](#search-source-files)

## Connect a device

Open a terminal on the computer you want to connect. For a first test, choose a folder containing only a sample file you are comfortable sharing.

```sh
npx @0ps/mcp
```

In Windows Command Prompt and PowerShell, use `npx.cmd @0ps/mcp`. This also works if PowerShell blocks `npx.ps1`. You can keep your execution policy as it is. To verify an installed version, use the matching [release tag](https://github.com/Aimtaim/0ps-mcp/tags).

1. Press **Enter** for **My devices**. For one folder, choose [Projects](#connect-one-folder-in-the-browser). The other choices are **Team devices** and **Support**.
2. Check the suggested folder before pressing **Enter**, or enter the path to an existing folder.
3. Choose **Read only** for the initial test. The default `ask` mode allows reads without prompting and asks you locally before changes and shell commands.
4. Sign in to 0ps in your browser. Compare every group of the device code, then check the computer name, folders and permissions. Decline if anything differs. Keep your pairing code and link private.
5. When the terminal says **Online**, check [My devices](https://gateway.0ps.ch/geraete). Keep the terminal open. **Ctrl+C** stops this foreground agent. Run the same command to reconnect.

The agent retries brief connection failures until the confirmation expires. If time runs out, run the displayed command again and compare the new code. For a new pairing, keep standard error attached to the terminal so that private links and codes stay out of log files.

### Connect through a proxy

In a network that only lets a proxy out, set the proxy address before you start the agent. The agent reads `HTTPS_PROXY` and `NO_PROXY` the way curl and npm do.

```sh
HTTPS_PROXY=http://proxy.example:3128 npx @0ps/mcp
```

In Windows PowerShell, set `$env:HTTPS_PROXY = "http://proxy.example:3128"` first. The connection to the gateway stays encrypted inside the proxy's tunnel, and the agent still checks the gateway's certificate. If your network inspects HTTPS traffic, also point `NODE_EXTRA_CA_CERTS` to your organisation's certificate file. For a proxy that asks for a sign-in, put the user name and password into the address. `npx @0ps/mcp check` shows whether the gateway was reached through the proxy. SOCKS proxies and automatic proxy configuration (PAC) are not supported.

Autostart does not see the variables of your terminal. Set the variable for your user account instead: on Windows as a user environment variable, on Linux in `~/.config/environment.d/proxy.conf` with the line `HTTPS_PROXY=http://proxy.example:3128`, on macOS with `launchctl setenv HTTPS_PROXY http://proxy.example:3128` after each restart.

### Connect your AI chat

Follow the [connection guide](https://gateway.0ps.ch/anleitung) for an app that supports remote MCP servers with OAuth. Enter `https://gateway.0ps.ch/mcp`, sign in with the same 0ps account and ask the chat to run `list_devices`. Ask it to read the sample file. Check the terminal activity and the result in chat. **Tool results travel through the gateway and may include file contents.**

For a desktop app, run `npx @0ps/mcp bind` in a second terminal. Check the detected apps and paths before confirming. The agent backs up existing configuration files in the same directory and adds the server address. Keep those backups private. Restart the app and complete OAuth there.

| Command after `npx @0ps/mcp` | Configuration |
| --- | --- |
| `bind cursor` | Cursor's own configuration file |
| `bind codex` or `bind chatgpt` | Shared configuration for Codex and ChatGPT Desktop on the same Codex host |
| `bind claude` | Instructions for manual setup |

### Find your way around

In the tables and text below, append short commands to `npx @0ps/mcp`. For example, `folders check` means `npx @0ps/mcp folders check`. If you use a custom profile, pass the same `--config PATH` to subsequent commands that support it.

| Command | What to expect |
| --- | --- |
| `menu` | Choose My devices, Teams, Support, Connection or Settings for the default profile. Pick a number, or press **Enter** or **0** to go back. Short tasks return to the menu. A running agent takes over the terminal. |
| `help`, `help run`, `help all` | Quick reference, startup examples or the full command list. Use `help team` or `team --help` for a single topic. |
| `language en` | Save English. Use `--lang en` for one invocation. Some local project screens in this release use German. |
| `status` | Check the local pairing, stored settings, running agent and startup service. |
| `check` | Test gateway connectivity and any terminal sign-in. An expired sign-in leaves the device paired. |
| `doctor` | Diagnose setup and connectivity without printing email addresses, tokens or paths. |
| `open` | Open the dashboard. Use `open team --no-browser` to print a URL. Noninteractive terminals also print the address. |

Opening a page leaves pairing and permissions unchanged. The standard shortcuts lead to the 0ps gateway. A custom gateway opens its own corresponding pages.

| Command | Destination |
| --- | --- |
| `open console` | [My account](https://console.0ps.ch/) |
| `open devices` | [Online status, reported version and device removal](https://gateway.0ps.ch/geraete) |
| `open team` | [Teams, projects, members and permissions](https://team.0ps.ch/) |
| `open sessions` | [Review and revoke terminal sessions](https://gateway.0ps.ch/einstellungen/sitzungen) |
| `open login` | [Browser sign-in](https://login.0ps.ch/) |
| `open admin` | [Administration for authorized accounts](https://admin.0ps.ch/) |

### Sign in and revoke access

Use `login` to sign in directly from a terminal with Google or an email code. If you have a passkey or authenticator, compare the terminal number before confirming in the browser. **Another method** offers previously configured alternatives, including a single-use backup code. If the CLI cannot handle this step, try `npx @0ps/mcp@latest login`.

When your system accepts a browser launch, the terminal hides the sign-in link. If no window appears, cancel with **Ctrl+C**, run `npx @0ps/mcp login --no-browser` and open the private link yourself. Compare two groups of three characters for terminal sign-in, two groups of four for device pairing and three groups of four for support. You can select and copy the plain code line.

- `logout` removes the local sign-in and keeps the device paired. Check `open sessions` if the gateway cannot confirm revocation.
- To remove a device, sign in first for gateway revocation, then run `unpair`. Confirm the device. This removes the local token and autostart while keeping your folders. Verify removal with `open devices`.
- Both commands can return exit code 1 when confirmation is pending, even if the local change succeeded.

## Manage access

A device needs both local permission and a matching gateway grant. For ordinary file tools, the accessible folders are the intersection of those two lists. Adding a local folder alone cannot expand the gateway grant. Review missing folders at the next pairing.

| Mode | Local behavior for granted operations |
| --- | --- |
| `read-only` | Allows reads. Blocks writes and shell commands. |
| `ask` | Allows reads. Prompts before writes and shell commands. |
| `custom` | Set reading, writing and shell access independently to `allow`, `ask` or `deny`. |
| `folder-bypass` | Skips individual prompts. File tools still check folder boundaries. |
| `system-bypass` | Skips individual prompts. Separately approved system grants can extend access beyond the listed folders. Certain sensitive paths require an additional grant. |

**Shell commands need a separate grant.** The folder list constrains the starting directory. Commands run with the operating system permissions of your local account. The agent's checks provide no operating system sandbox. Leave shell access disabled if you only need to share files.

Confirm any bypass explicitly. If you add folders or permissions in the browser during pairing, the terminal asks again before activating the broader access. Declining prevents connection. Check `open devices` for an entry you may need to remove.

### Edit the folder list

Run `npx @0ps/mcp folders` on the paired computer. The menu edits a draft. Redirecting input or output makes it read-only. The list contains local paths.

| Key | Action |
| --- | --- |
| **6** | Browse with ↑ and ↓. Use → to enter a folder and ← to go up. **Enter** selects it and **Esc** returns. |
| **1** | Type a path, including paths on another drive. |
| **2** | Remove a list entry while keeping the files. A shared parent can still provide access. |
| **3** and **4** | Choose a saved folder for the team or stop sharing it. Stop the previous share before switching. The folder stays in your own list. |
| **U** and **0** | Undo the last edit or discard the entire draft. |
| **5** | Preview changes and the saved local rules for reads, writes and shell access. |
| **7** | Check the saved profile, even while editing a draft. |

Let tasks finish, then stop the foreground agent with **Ctrl+C** in its original terminal or stop its service. Confirm saving. A new team share requires typing `TEAM`. An empty list is valid. Restart the agent and verify access.

**Each launch with `--allow` replaces the entire folder list.** Include every folder you want to keep in that invocation. Substitute your own paths.

```sh
npx @0ps/mcp connect --allow ./A --allow ./B --mode read-only
```

The `--scope` option proposes grants during pairing. For an existing pairing, review grants in `open devices`. Use `mode read-only` to save the mode for the next start. The running agent keeps its current mode until then. The `--permission` option belongs to support sessions.

### Check who has access

```sh
npx @0ps/mcp folders list
npx @0ps/mcp folders check
npx @0ps/mcp folders check .
npx @0ps/mcp folders check "./My project"
```

The first command works offline and shows saved paths. The checks require the owner's terminal sign-in. They send the device ID and terminal credentials to the saved gateway. The path you enter stays local.

The report compares the live connection, version, mode and loaded settings with the gateway grants. It shows abbreviated member IDs and grant lifetimes. **My devices** means no team share in this profile. **Team devices** identifies the chosen team folder, **Inside team** a subfolder and **Has team** a parent whose other contents remain outside that share.

This snapshot opens no files and tests no writes. Check filesystem permissions, protected files, direct grants to other accounts, other profiles and separate browser projects independently. An incomplete check returns 1, for example after disconnection or a profile mismatch. A completed check returns 0 even if the result is denied.

**Upgrade agents older than 0.4.49 before reusing a startup service.** Older agents can make removed folders available again. Verify the running version in `open devices`.

## Projects and teams

### Save an attachment from team chat

Open a file preview, choose **Save to project**, then select a project with active write access and a destination folder. Confirm the new file on the team device. Existing files are never overwritten. Images, PDFs and supported media require agent 0.4.70 or later. The limit is 1 MB per file. Browsing folders and saving files count towards the tool quota. Deleting the chat message leaves the project copy in place.

### Connect one folder in the browser

Run `npx @0ps/mcp projects` on the computer containing the folder. Keep the terminal and local browser tab open. You need a graphical desktop. Your personal agent can keep running, and a device pairing is optional. Try `projects demo` with sample data first.

1. Sign in at the terminal. Without an account, you can prepare a separate local list. It stays local when you sign in later.
2. Choose a folder and name it. Select **My devices** or **Team devices**. The command from **Teams → your team → Team devices** uses `--team` to preselect the team. If present, `--device` also checks the computer. These options grant no access. If the team is missing, check your account and reload the teams.
3. Choose permissions and duration. Review the selection and save it locally. Access remains inactive.
4. Choose **Connect to account**. Check the folder in the terminal. Type `y` or `j` and press **Enter** within 60 seconds. If it expires, try again. Connecting sends the folder name and path to your account.
5. For a new team project, check the assignment in the correct account and confirm **Add project**. Return to the local tab and sync with your account if needed.

To turn your own folder into a team project, open its details in the folder list. Disconnect any active folder connection, select team setup and review the permissions again. You can discard the change until you confirm it in your account. Reconnect the previous folder manually if needed.

Use the steps view to review the session. Disconnect to end access or press **Ctrl+C** to close local setup. Reopen saved entries from the folder list. Browser projects have independent permissions. The `folders` command manages the selected device profile only.

### Share a team folder from the terminal

Run `npx @0ps/mcp team` as the device owner. If an agent already runs with a configured team folder, `npx @0ps/mcp@latest team` opens its guide while it stays connected. To switch modes, finish tasks and stop the current agent first. Check `status` if you are unsure how it started. On Linux the guide offers a stop command when it recognizes the running systemd user service.

1. Select a dedicated project folder free of credentials and approve local sharing. On a paired device choose an allowed folder. Home directories, drive roots, hidden folders and symbolic links are excluded.
2. On a new device, choose **Read only** by default or ask before changes, then pair with your own account. An existing pairing retains your personal permissions.
3. Follow the browser link. Select or create your team. Match the device and exact folder, then add the project if missing. Invite members. Each person signs in with their own account and requests access. Review each request individually. Keep your pairing code private.
4. Keep the agent terminal open. Sign in with `login` in a second terminal if necessary, then run `folders check`. You can also run the check from the guide.

Every permitted team file change requires the host's local approval. Team writes require an interactive terminal. Team access excludes shell commands, and emergency stop is unavailable in team mode. Other folders stay outside the team share.

To disable the share, stop the agent and run `team off`. Your device stays paired. Revoke outstanding grants at the gateway. Stop any foreground agent before restarting its background service.

## Get support

Run `npx @0ps/mcp diagnose` or `npx @0ps/mcp support`. Keep the terminal open. The local browser assistant shows recent decisions for this tab.

1. Choose setup, a slow computer, network issues or file help. Diagnostics can run without sharing a folder.
2. Share only the folders needed. **Read only** is the default. **Read and edit** also lets the helper create directories and create or edit text files. Support excludes deletion and shell commands.
3. With **Before each action**, choose 15, 30, 60 or 120 minutes, or until you end the session. Each request requires approval within 30 seconds. **Only at the start of the session** allows the chosen actions for up to 60 minutes after approval.
4. Review your choices. Give the five-minute, single-use code only to a helper you contacted yourself. They sign in at [Support](https://gateway.0ps.ch/support) and enter it. Verify their email address before allowing the session.
5. Choose **End support** or press **Ctrl+C**. Disconnecting also ends the grant. **Closing the tab alone leaves access active.** Your device pairing stays intact. The helper or their AI service may retain previously shared data.

For terminal-only diagnostics use `diagnose --no-browser`. For terminal-only file sharing use `support --no-browser`.

## Watch activity

The live view shows connection time, running and queued calls, local start times, tools and outcomes. A command remains active until it finishes, even after the chat receives a task ID. The view omits arguments, paths and contents and creates no extra log file. Approval prompts still show the action and take priority over the display.

| Option for this launch | Display |
| --- | --- |
| `--live compact` | Up to five entries, or three in a short window |
| `--live details` | Up to eight entries, with categories at 65 columns and sequence numbers at 74 |
| `--live off` | Hide activity and keep all approval prompts |

These options also work with `run` and `team`. Duration appears at 55 columns. Below 39 columns or 14 rows the display switches to short lines and prioritizes problems. It needs at least 20 columns and 5 rows. In tight spaces, `!` means error, `den` denied and `part` partial. Use `OPS_LIVE=ascii` for a plain border or `OPS_LIVE=0` to hide the view. Redirected output, background services, `OPS_PLAIN=1` and `NO_COLOR` also hide it.

Ping uses the last unambiguous gateway response. Retries leave the previous value in place. A disconnect clears it. After reconnection the display counts new calls and still-running tasks, preserving their start times. The final summary counts each call once across the session, including grouped status checks. Mode and update messages are informational. A queued update still needs any required approval.

### Open a second terminal

```sh
npx @0ps/mcp watch --live details
```

Use the same computer, operating system account and profile as the running agent. The viewer can follow a startup service or an agent with its main display hidden. For `watch`, use version 0.4.68 or later for both the viewer and the agent. Finish active tasks before upgrading older agents. An ordinary second launch can offer this view too. Press **Enter** to skip it.

The viewer receives events through a local socket or Windows pipe. It opens no extra gateway connection and cannot approve requests. The agent keeps up to 100 entries in memory, groups nearby equivalent status checks and retains recent events across reconnects. Reopen the viewer after replacing or restarting the agent.

| Key | Action in the second terminal |
| --- | --- |
| **Space** | Pause or resume the display. The agent keeps working. |
| **↑** or **↓** | Move one line. Scrolling back freezes the view. |
| **D** | Switch between compact and detailed views. |
| **F** | Filter for failures, denials, partial results, timeouts, busy or stopped calls. |
| **/** | Search tool names such as `read_file`. Press **Enter** to apply. |
| **H** | Toggle help. |
| **Esc** or **End** | Clear the search and filters and return to live activity. |
| **Q** or **Ctrl+C** | Close only the viewer. During a search, **Q** enters a character. |

## Stop a command

On a personal device, open **My devices → Edit device → Running tasks**. Check the program, start time and task ID. Confirm **Stop** for the chosen task. Other tasks and permissions stay in place.

**Emergency stop** requests cancellation of all terminal tasks managed by the agent and restricts your access to at most the folder reads you already had. Grant write and shell permissions again before using them. Check the device's response. If stopping is unconfirmed, refresh the list and inspect the computer. Completed changes and independently started services can remain.

- **Gateway disconnected.** The agent checks the connection after 10 seconds, retries after 3 seconds and closes an unanswered connection 3 seconds later. It retries about a second later, then at increasing intervals. On reconnect it applies current permissions and discards old prompts. Pending emergency stops are delivered again. A command may keep running until its timeout. Check its status and output before repeating it.
- **Agent exited.** A local watchdog requests termination of each managed command and its tracked subprocesses, including on **Ctrl+C**. An empty marker beside the configuration records an outstanding command without storing its text or output. If creating the marker fails, the command cannot start. A watchdog failure or unconfirmed exit can leave a marker behind. Check the computer directly. The restarted agent never kills a process based on an old process ID.

## Recover files

For personal devices, the agent previews writes, edits, copies, moves and deletions when a local approval is required. Bypass modes keep their prompt rules. If the file changes after review, read it again and review the proposed change again.

**Backups are off by default.** If you have no RAW password, set one locally with `npx @0ps/mcp raw-passwort` and restart the agent. Keep previous passwords for older backups and encrypted history.

1. Open **Devices → Recovery**, select your connected device, enable backups and confirm locally. The suggested limits are 7 days and 100 MiB. You can choose 1–90 days and 1–1,024 MiB.
2. Decrypt the list in your browser with your RAW password. Select one change or available backups for a task. Review the preview. Large, binary or sensitive content may show only metadata.
3. Request recovery and verify your identity in the dashboard. Compare the code with the terminal or local dialog. Approve on the device only if it matches. Restoring a change that created a file moves that file to the trash.

The agent stores up to 100 encrypted backups locally. Eligible files are regular files up to 8 MiB each in shared folders. Directories, protected paths, shell commands, team activity and support actions are excluded. A restore group can include up to 64 paths and 64 MiB of previous and current content combined.

The dashboard receives an encrypted list and preview. Retention checks run when saving, on access and roughly hourly while connected. Disabling backups stops new copies. Existing entries still expire. Losing the computer also loses these local backups.

## Install the local command

Run `npx @0ps/mcp setup` or use the prompts on first interactive setup or sign-in. Press **Enter** to skip each optional step. The local launcher, optional GNOME fonts and autostart are separate choices.

With your approval the CLI stores a copy in `cli-app` beside the default configuration and creates `~/.local/bin/0ps` or `%USERPROFILE%\.local\bin\0ps.cmd`. Follow the displayed PATH instructions if needed. Setup leaves your shell profile and startup settings alone. It preserves unrelated commands and asks before replacing an older npx shortcut.

With Node.js installed, the launcher works after the npm cache is cleared. Gateway access still requires a connection.

```sh
0ps check
0ps folders
0ps --logo=demo
```

- `install` pairs the device if needed and sets up background startup. Check `status` afterward.
- `uninstall` removes autostart and keeps your pairing. Adding `--purge` also deletes the local configuration and token. Use `open devices` to check the pairing at the gateway.
- To update just the local CLI, finish tasks, stop the agent and run `npx @0ps/mcp@latest setup`. The agent checks the signature and asks before replacing its copy.
- `setup remove` removes the launcher. It removes program files only if they match an independent copy of the same version. Pairing, startup and fonts stay in place. Use `--logo-remove` separately for fonts.

### Windows startup

Use `npx.cmd @0ps/mcp install` to start 0ps when you sign in to Windows. The task uses your current Windows account with limited privileges. Its name in Task Scheduler is still `LocalBridge` for compatibility.

Running `install` again does not start, enable or replace an existing task. If 0ps confirms that your CLI task is disabled, open **Task Scheduler**, select **LocalBridge** and check the account, sign-in trigger and program path. Choose **Enable** only if they match your installation and you want 0ps to start at your next sign-in.

If 0ps cannot confirm the task belongs to this profile, leave it unchanged. An older trigger may have no user assigned. You can still run `npx.cmd @0ps/mcp` in a terminal while you check the task.

## Update the agent

Check **My devices** for the running agent's version. The update notices in `status` and `check` refer to the CLI you just invoked. A second launch leaves the running version in place.

### Update from your account

As the owner, choose **My devices → Update** and verify your identity. The agent must be online. A busy agent can queue the request for up to five minutes while tasks finish. You can leave the page and reopen the device row to check progress. Team members and support guests cannot request an update through their grants.

When local confirmation is required, you have up to 45 seconds to respond. After a connection change, rejection or expiry, confirm a new request. The agent verifies the approved npm package's signature and contents, installs it and reconnects. **Check the newly reported version before assuming success.** Without autostart, use `0ps` or `npx @0ps/mcp@latest` to start again.

- **Remote approval.** From 0.4.64, permanently paired devices normally accept account approval for one device and version, including in team mode. Existing preferences remain in effect. Under **Updates** you can require local approval for every installation. Relaxing that rule needs one local confirmation. Temporary project connections lack these settings.
- **Automatic updates.** These start disabled. Enable them separately for each permanently paired device in **Settings**. If local confirmation is required, change that preference first. One-time remote approval leaves automatic updates off. Once enabled, checks begin after a minute of idle time and recur roughly every six hours. Active tasks take priority. Review the setting after pairing again or changing permission mode.
- **Older agents.** The installed version controls the first update. Follow any local prompt. Since 0.4.60, prior local permission to install after account approval can remove this prompt. Personal browser updates start at 0.4.35. Team mode requires the running agent to advertise owner updates. Older team agents may need one manual upgrade. Keep the team share in place and verify it afterward with `npx @0ps/mcp@latest folders check`.

Select the reported version to review features. A last reported version may be stale. If details are missing, run diagnostics on a connected device with read access. If the chat lacks a verified feature, refresh its tool list.

### Update manually

After tasks finish, use the same operating system account on your paired device. Run this command on its own. It preserves pairing and permissions and refreshes managed startup and CLI copies.

```sh
npx @0ps/mcp@latest update
```

On **Windows or Linux**, use a second terminal if the agent is running. On Windows, option **1** opens the browser update. If unavailable, choose **2** for the manual process. On Linux, follow the prompt after detection.

Confirm the package check. Wait for verification to complete and for all tasks to finish. Then press **Ctrl+C** in the **original** terminal. For Windows autostart, stop the **LocalBridge** task in Task Scheduler instead. For a Linux service, follow its specific instructions. The second terminal waits up to three minutes and reconnects automatically. **Ctrl+C** there cancels the wait. Recheck status after a profile change or unexpected restart.

On other systems, stop the old agent normally before running the manual update.

## Terminal display

Use `display` to save your preferred activity view, border, background and logo for future launches. Preview changes with sample data. Pairing and terminal-specific image settings remain separate. Command options and environment variables take precedence.

| Option after `npx @0ps/mcp` | Purpose |
| --- | --- |
| `--logo` | Show just the logo. |
| `--logo=demo` | Preview codes and results using sample data without signing in, pairing or starting the agent. |
| `--logo-status` | Check this terminal's settings and supported features offline. |
| `--logo-setup` | Run on its own. **1** previews image mode and asks before saving, **2** saves the grid and **3** restores automatic selection. |

The CLI sizes each element independently. It can show a plain logo alongside a graphical code. Automatic selection sends no terminal queries and saves no settings. Manual choices are local to the operating system and terminal type. Windows Terminal and iTerm2 also distinguish profiles when available. WSL uses its own settings. A small window temporarily falls back to simpler output.

### Sizes and image formats

Sizes below are columns × rows. The copyable code line remains available when an image cannot fit.

| Terminal | Automatic display |
| --- | --- |
| Windows Terminal 1.22 or newer with a detected version | SIXEL logo at 72 × 22. Large results at 56 × 24. |
| Classic Windows console with 24-bit color and half blocks | Shaded logo at 63 × 24, large at 80 × 30. Device code at 78 × 24 and support code at 119 × 24. |
| GNOME Terminal with VTE 0.68+, UTF-8 and 256 colors | Diagonal outlines without additional fonts. Sign-in number at 56 × 18, device code at 76 × 21 and support code at 116 × 21. |
| Kitty or Ghostty with its own TERM identifier | Transparent PNG via Kitty graphics at 50 × 22. |
| iTerm2 or WezTerm | Inline PNG at 50 × 22. |
| foot or foot-direct | SIXEL at 72 × 22. |

SIXEL numbers fit at 42 × 18, device codes at 54 × 21 and support codes at 84 × 21. PNG output contains only the public logo. Fallbacks include block art at 62 × 24, a compact wordmark at 34 × 18 and plain `0ps` in smaller windows, without UTF-8 or with redirected output. Automatic image output stays off over SSH, in CI, in tmux and when redirected.

### Windows, WSL and macOS

CMD and PowerShell both run inside either Windows console. Open the desired terminal and run `npx.cmd @0ps/mcp --logo-status` and `npx.cmd @0ps/mcp --logo=demo`. Windows Terminal detection may start local PowerShell without a profile once to check parent process names, start times, paths and IDs. A timeout or failed check falls back to a grid. Try `--logo=sixel` once before saving a preference.

| In this window | CMD | PowerShell |
| --- | --- | --- |
| Enable SIXEL | `set "OPS_LOGO=sixel"` | `$env:OPS_LOGO='sixel'` |
| Use solid blocks | `set "OPS_LOGO=blocks"` | `$env:OPS_LOGO='blocks'` |
| Remove the override | `set "OPS_LOGO="` | `Remove-Item Env:OPS_LOGO` |

If the launcher is missing, open a new terminal and run `where.exe 0ps`. Use `npx.cmd @0ps/mcp setup` for the PATH instructions. If npm is missing, check `node --version` and `where.exe npx.cmd`.

**WSL** uses a separate Linux installation and pairing. Check `node --version` and `command -v npx` inside the distribution. Use `npx` there. WSL defaults to a grid. In Windows Terminal 1.22 or later, try `--logo-setup` directly in WSL. Use `export OPS_LOGO=sixel` for this shell and `unset OPS_LOGO` to resume saved or automatic selection. Image mode stays off in tmux, GNU Screen and the integrated VS Code terminal.

**macOS** uses block art in Apple Terminal. Try iTerm2, WezTerm or Ghostty for PNG output. Check window size and UTF-8 if you see only plain text. On both Windows and macOS, font installation and removal options display guidance without changing files.

### Optional GNOME Terminal fonts

```sh
npx @0ps/mcp --logo-install
npx @0ps/mcp --logo-status
```

The two optional fonts add private-use glyphs for the logo, codes and results. They preserve your regular terminal font and profile. Files go under `~/.local/share/fonts/0ps-terminal/` or the equivalent under `$XDG_DATA_HOME`. Finish active tasks, fully exit GNOME Terminal and reopen it so Fontconfig and the new process can use the fonts. They stay off over SSH.

The small logo needs 56 × 24 and the large one 80 × 25. The sign-in number needs 41 × 18, device code 55 × 21 and support code 85 × 21. For fine stripes on a 10 × 19 pixel cell grid, try `OPS_LOGO_GRID=19 npx @0ps/mcp --logo` instead of the default 10 × 20. Use `--logo-remove` to remove unchanged 0ps fonts. Modified and unrelated files remain.

### One-time display overrides

In Bash or Zsh, try `OPS_LOGO=compact npx @0ps/mcp --logo`. Other choices include `auto`, `blocks`, `text` and `mosaic`. Use `sixel`, `kitty` or `iterm` only with compatible terminals. xterm's identifier alone cannot confirm SIXEL support. An explicit `OPS_LOGO` takes priority even when set to `auto`. Choose `OPS_THEME=light` or `OPS_THEME=dark` for contrast. Use `NO_COLOR=1` to disable colors and images or `OPS_PLAIN=1` for a plain wordmark.

## Check a running command from an MCP client

If the gateway lists `statusOnly`, use `get_task_status` with the original `deviceId` and `taskId`, `statusOnly: true` and `waitMs: 5000`. The agent can reply as soon as the command finishes. Older agents may reply immediately. While the status is `running`, wait at least `retryAfterMs` before the next check. After the task ends, fetch the output once if needed by omitting `statusOnly`. Never start the command again just to get its output.

For a folder preview, `list_directory` accepts `namesOnly: true` on personal devices and team projects. Omit it to include sizes and modification times. A shorter page only compares names and types when using `reuse`.

## Search source files

Check `get_capabilities` for `features.sourceSearch` and `features.scopedFocus`. Older agents may ignore `focus`. Content search defaults to documents. For source files, specify `extensions` explicitly. Supported extensions are `ts`, `tsx`, `js`, `jsx`, `mjs`, `cjs`, `mts`, `cts`, `py`, `go`, `rs` and `css`. Source files must be valid UTF-8 without null bytes and at most 20,000,000 bytes. Check `scanned`, `errors`, `total` and pagination.

For example, pass these arguments to `search_file_contents` to look for a declaration inside a TypeScript function. Substitute a paired device ID and shared path.

```json
{"deviceId":"<device>","path":"/project/src","extensions":["ts"],"query":"runReadBundle","focus":["const deadline"],"limit":1}
```

For a Markdown record, use the exact heading and request the fields you need.

```json
{"deviceId":"<device>","path":"/project","extensions":["md"],"query":"Ticket 420","focus":["Team:","Status:"]}
```

- With `focus`, the anchor for `search_file_contents` is a single-line `query` of up to 96 characters. For `read_multiple_files` or `search_files`, the first focus term anchors the search across up to 20 specified or matching files. With `features.bundleFocus`, the same rules apply to each search in `read_bundle` within its per-operation limits.
- Supply 1–8 case-insensitive literal terms of up to 64 characters each. Snippets contain up to 1,024 characters. Line numbers start at 1. Subtract one to obtain the `read_file` offset. Document lines refer to extracted text.

| Result field | Interpretation |
| --- | --- |
| `scope` = `section` | Exact Markdown heading at levels 1–6, ending at the next heading. Colon-terminated fields are checked for duplicates. |
| `scope` = `definition` | JS or TS function, method or assigned function. The TypeScript parser loads on demand and handles one file of up to 524,288 UTF-16 code units. |
| `scope` = `literal` | Text match only. Its relationship to a record or symbol remains open. |
| `state` = `ok` | The requested snippets were found within the scope. |
| `state` = `missing` | Inspect `missing` for absent terms or a definition in another file. |
| `state` = `ambiguous` | Several candidates or fields matched. Inspect up to eight entries in `lines`. No value is selected. |
| `state` = `incomplete` | Check `truncated` and read the relevant lines directly if text, parser limits or clipping prevented a complete result. |

For a single identifier across JS and TS files only, the agent ranks matching definitions first before pagination. It examines a prefix of up to 32 matching files and 2,097,152 UTF-16 code units. Check `rankedPrefix` for partial ranking and `multipleDefinitions` for competing definitions. Review the actual paths. This search neither executes source code nor resolves imports.

On Linux, focused content searches can retain checksums for up to 4,096 misses in memory for 30 seconds. Keys account for device, user, available session, permissions, search text, path and file metadata. The agent rebuilds the file list and rereads hits. It skips this cache for unverified users, sensitive paths and Office, PDF or OCR results. Disconnecting clears it. For a fresh check on filesystems with coarse timestamps, disable optional adaptive search and omit `focus`.

### Test search locally

From `device-agent`, after [installing the locked dependencies](../README.md#verify-the-npm-package), run the tests included in this repository with Node.js 22.

```sh
npm run build
npm test
```

See the [source search tests](../device-agent/test/source-search.test.ts), [code scope tests](../device-agent/test/code-scope.test.ts) and [Markdown scope tests](../device-agent/test/markdown-scope.test.ts). The public tests run without the private gateway. The separate `test:gateway` command requires the internal server environment.
