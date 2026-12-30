# 0ps · Local MCP agent (`@0ps/mcp`)

**English** · [Deutsch](#deutsch)

Connect an AI chat to selected folders on your computer. The 0ps agent checks requests locally and sends results back through the gateway. Start with a test folder and read-only access.

[Source and package verification](https://github.com/Aimtaim/0ps-mcp#verify-the-npm-package) · [Terminal demo](https://github.com/Aimtaim/0ps-mcp#terminal-demo) · [Permissions and data flow](https://github.com/Aimtaim/0ps-mcp/blob/main/SECURITY.md)

Check that the version listed on GitHub matches the package you want to verify.

You need Node.js 20 or later with npm. Use your own 0ps account for personal devices and team projects. Guests can receive support without an account.

[Connect a device](#connect-a-device) · [Manage access](#manage-access) · [Projects and teams](#projects-and-teams) · [Get support](#get-support) · [Watch activity](#watch-activity) · [Stop a command](#stop-a-command) · [Recover files](#recover-files) · [Update the agent](#update-the-agent) · [Terminal display](#terminal-display) · [Search source files](#search-source-files)

## Connect a device

Open a terminal on the computer you want to connect. For a first test, choose a folder containing only a sample file you are comfortable sharing.

```sh
npx @0ps/mcp
```

In Windows Command Prompt and PowerShell, use `npx.cmd @0ps/mcp`. This also works if PowerShell blocks `npx.ps1`. You can keep your execution policy as it is.

1. Press **Enter** for **My devices**. For one folder, choose [Projects](#connect-one-folder-in-the-browser). The other choices are **Team devices** and **Support**.
2. Check the suggested folder before pressing **Enter**, or enter the path to an existing folder.
3. Choose **Read only** for the initial test. The default `ask` mode allows reads without prompting and asks you locally before changes and shell commands.
4. Sign in to 0ps in your browser. Compare every group of the device code, then check the computer name, folders and permissions. Decline if anything differs. Keep your pairing code and link private.
5. When the terminal says **Online**, check [My devices](https://gateway.0ps.ch/geraete). Keep the terminal open. **Ctrl+C** stops this foreground agent. Run the same command to reconnect.

The agent retries brief connection failures until the confirmation expires. If time runs out, run the displayed command again and compare the new code. For a new pairing, keep standard error attached to the terminal so that private links and codes stay out of log files.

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

Use the same computer, operating system account and profile as the running agent. The viewer can follow a startup service or an agent with its main display hidden. For `watch`, use version 0.4.68 or later on both ends. Finish active tasks before upgrading older agents. An ordinary second launch can offer this view too. Press **Enter** to skip it.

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

## Why do some files still say LocalBridge?

0ps was originally called LocalBridge. Existing installations still use the old name for some configuration paths, the Windows scheduled task and installation detection. The older command alias runs the same program as `0ps`. Leave your existing files and services in place.

---

## Deutsch

[English](#connect-a-device) · **Deutsch**

[Quellcode und Paketvergleich](https://github.com/Aimtaim/0ps-mcp/blob/main/README.de.md) · [Berechtigungen und Datenfluss](https://github.com/Aimtaim/0ps-mcp/blob/main/SECURITY.de.md)

Verbinde einen Rechner mit 0ps und gib einem KI-Chat gezielt Zugriff auf Ordner.
Du brauchst Node.js ab Version 20. Für **Meine Geräte** und **Teamgeräte** brauchst du ein 0ps-Konto. Als Support-Gast brauchst du keines.

```sh
npx @0ps/mcp
```

**Windows** · In CMD und PowerShell funktioniert `npx.cmd @0ps/mcp`. Verwende diese Schreibweise auch dann, wenn PowerShell das Skript `npx.ps1` blockiert. Die Ausführungsrichtlinie kann unverändert bleiben. Mit `npx.cmd @0ps/mcp --logo=demo` prüfst du die Darstellung mit Beispieldaten.

Beim ersten Start wählst du **Eigene Geräte** (Enter), **Teamgeräte**, **Support** oder **Projekte**. Für einen einzelnen Projektordner wähle **Projekte** im Menü oder öffne die [Projekteinrichtung](#eigene-ordner-und-teamprojekte-im-browser-einrichten) mit `npx @0ps/mcp projects`.

`npx @0ps/mcp help` zeigt die wichtigsten Befehle. Mit `npx @0ps/mcp help run` bekommst du Startbeispiele, mit `npx @0ps/mcp help all` die vollständige Referenz.

### Weshalb taucht LocalBridge auf?

0ps hiess in der Entwicklung LocalBridge. Bestehende Installationen verwenden den Namen weiterhin für einzelne Konfigurationspfade, die geplante Aufgabe unter Windows und die technische Erkennung des Agenten. Der ältere Befehlsalias startet dasselbe Programm wie `0ps`. Du musst deine Dateien und Dienste nicht umbenennen.

### Menü und Anzeige

Mit `npx @0ps/mcp menu` wählst du im Terminal **Eigene Geräte**, **Teams**, **Support**, **Verbindung** oder **Einstellungen**. Im Untermenü führt dich eine Zahl zum gewählten Ablauf. Enter oder 0 geht zurück. Nach einer kurzen Aktion wie dem Anpassen der Anzeige landest du wieder im zugehörigen Untermenü. Beim Start eines Agenten übernimmt das laufende Programm das Terminal. Das Menü verwendet das Standardprofil.

Mit `npx @0ps/mcp display` speicherst du die Ansicht für künftige Starts unter deinem Benutzerkonto. Zur Auswahl stehen Protokoll (kompakt, Details, aus), Rahmen (automatisch oder ASCII), Hintergrund (automatisch, dunkel, hell) und Logo (automatisch, kompakt, Textgrafik). Die Hintergrundwahl passt die Farben an dein Terminal an. Nach einer Änderung siehst du die Vorschau direkt mit Beispieldaten. Die Einstellungen liegen getrennt von der Kopplung und der Bildauswahl für einzelne Terminalprogramme. Die Automatik berücksichtigt diese Bildauswahl wieder. Startoptionen und Umgebungsvariablen haben Vorrang.

### Eigenes Gerät koppeln

Wähle im Terminal **Eigene Geräte**. Im Browser findest du den Rechner unter **Meine Geräte**.

1. **Ordner wählen.** Mit Enter übernimmst du den angezeigten Ordner. Falls kein Ordner vorgeschlagen wird, gib einen vorhandenen Pfad ein.
2. **Rechte prüfen.** Beim ersten Start ist `ask` voreingestellt. Lesen ist erlaubt, Änderungen und Befehle brauchen eine lokale Bestätigung. Für einen reinen Lesezugriff wähle `read-only`.
3. **Im eigenen Browser bestätigen.** Melde dich bei 0ps an, vergleiche den Code und prüfe Gerätename, Ordner und Rechte. Behalte Code und Link für dich. Bei Abweichungen lehne ab.

Zum Kopieren kannst du die einzelne Codezeile im Terminal markieren und «Kopieren» wählen. Der Vergleichscode für dein eigenes Gerät bleibt privat.

Sobald **Online** erscheint, kannst du das Gerät unter [Geräte](https://gateway.0ps.ch/geraete) prüfen.
Lass das Terminal offen. Strg+C trennt die Verbindung. Derselbe Startbefehl verbindet ein gekoppeltes Gerät erneut.

**Windows** · Falls PowerShell die Datei `npx.ps1` blockiert, nutze `npx.cmd @0ps/mcp`. Du kannst die Ausführungsrichtlinie unverändert lassen. [Hilfe zu Logo, Codes und Windows-Befehlen](#windows-und-macos).

### Live-Protokoll

Nach der Verbindung zeigt der Rahmen die bisherige Verbindungsdauer und offene Anfragen. Im Kopf siehst du, wie viele Aufrufe gerade laufen oder auf einen freien Platz warten. Ein direkt gestarteter Befehl bleibt bis zu seinem tatsächlichen Abschluss aktiv, auch wenn der Chat schon eine Aufgaben-ID erhalten hat. Pro Zeile siehst du die lokale Startzeit, das Werkzeug und den Status. Ab 55 Spalten erscheint die Dauer der Anfrage.

| Startbefehl | Anzeige für diese Sitzung |
| --- | --- |
| `npx @0ps/mcp` | Kompakt mit bis zu fünf Einträgen, in niedrigen Fenstern drei |
| `npx @0ps/mcp --live details` | Bis zu acht Einträge, ab 65 Spalten mit Kategorie und ab 74 mit laufender Nummer |
| `npx @0ps/mcp --live off` | Ohne Live-Protokoll, mit allen Freigabefragen |

Die Option gilt auch bei `run` und `team`. Mit `--live compact` gilt die kompakte Ansicht auch bei einer anderen Voreinstellung. Der Zähler umfasst alle Aufrufe einschliesslich zusammengefasster Statusabfragen. Der Rahmen zählt erfolgreiche und abgelehnte Aufrufe. Auf kleinen Bildschirmen haben Fehler, Ablehnungen und Teilerfolge Vorrang. Bei sehr wenig Platz steht ! für Fehler, abg für abgelehnt und tlw für teilweise. Offene Aufrufe zählen zur Gesamtzahl.

Während einer Freigabe hat deine Eingabe Vorrang. Danach erscheint der aktuelle Stand. Nach einer Unterbrechung beginnt die Zählung von vorn. Noch laufende Aufträge behalten ihre Startzeit. Die Anzeige führt keine zusätzliche Protokolldatei. Argumente, Pfade und Inhalte bleiben ausserhalb des Rahmens. Die normale Freigabefrage zeigt weiterhin die Aktion, über die du entscheidest.

Mit `OPS_LIVE=0` blendest du das Protokoll aus. Mit `OPS_LIVE=ascii` nutzt der Rahmen einfache ASCII-Zeichen. Unter 39 Spalten oder 14 Zeilen wechselt die Ansicht zu kurzen Zeilen ohne Rahmen. Sie braucht mindestens 20 Spalten und 5 Zeilen. Bei umgeleiteter Ausgabe, im Hintergrunddienst sowie mit `OPS_PLAIN=1` oder `NO_COLOR` bleibt das Fenster aus. Mit `npx @0ps/mcp --logo-status` prüfst du die aktuelle Darstellung ohne Verbindung zum Gateway.

Ping zeigt die Laufzeit der letzten eindeutig zuordenbaren Antwort des Gateways. Die Messung nutzt bestehende Verbindungsprüfungen. Bei einer Wiederholung lässt sich die Antwort nicht sicher zuordnen, deshalb bleibt der letzte gültige Wert stehen. Sobald die Verbindung abbricht, verwirft 0ps den Messwert. Nach der Wiederverbindung zählt der Rahmen die neuen Aufrufe und noch laufende Aufgaben. Die Schlussübersicht zählt jeden Aufruf der gesamten Sitzung einmal.

Das Protokoll zeigt Änderungen am Zugriffsmodus und gemeldete Update-Schritte. «Update wartet auf Aufgaben» bedeutet, dass der Agent beschäftigt ist. Der Hinweis löst weder eine Installation noch eine Zustimmung aus.

### Zweites Terminal öffnen

Starte auf demselben Gerät mit demselben Benutzerkonto `npx @0ps/mcp watch`. Die Ansicht zeigt auch die Aktivität eines Agenten im Autostart. Beide müssen die Live-Ansicht unterstützen. Bei einem eigenen Profil gibst du dieselbe Datei mit `--config` an. Mit `watch --live details` erhältst du mehr Zeilen. Strg+C im zweiten Fenster schliesst nur die Ansicht. Wenn der Agent beendet oder ausgetauscht wird, öffne die Ansicht bei Bedarf erneut.

In CMD und PowerShell öffnest du die zweite Ansicht mit `npx.cmd @0ps/mcp watch`. Läuft noch ein Agent vor 0.4.68, lass laufende Aufgaben zuerst fertig werden. Die neue Ansicht ist verfügbar, sobald auch der Hauptagent mit einer unterstützten Version läuft.

Bei einem normalen zweiten Start kannst du das Live-Protokoll direkt öffnen. Enter überspringt die Frage. Der laufende Agent und seine Rechte bleiben unverändert.

Die Tasten gelten nur im zweiten Fenster. Der Verlauf umfasst bis zu 100 Einträge im Arbeitsspeicher. Der Agent fasst zeitlich nahe, gleichartige Statusabfragen mit demselben Ergebnis zusammen. Laufende Hintergrundbefehle bleiben beim Blättern verfügbar. Bei einer neuen Verbindung bleiben die letzten Ereignisse bis zum Ende des Agenten erhalten.

| Taste | Funktion in watch |
| --- | --- |
| Leertaste | Anzeige anhalten oder fortsetzen. Der Agent arbeitet weiter. |
| ↑ und ↓ | Um eine Zeile zurück oder vor. Beim Zurückblättern friert die Ansicht ein. |
| D | Kompaktansicht und Details wechseln |
| F | Fehler, Ablehnungen, Teilerfolge, Zeitüberschreitungen, belegte oder gestoppte Aufrufe filtern |
| / | Nach Werkzeugnamen suchen, etwa read_file. Enter übernimmt die Suche. |
| H | Tastaturhilfe ein- oder ausblenden |
| Esc oder Ende | Suche und Filter zurücksetzen und zur Liveansicht wechseln |
| Q oder Strg+C | Nur die Ansicht schliessen. Während der Suche ist Q ein Suchzeichen. |

Die Ansicht empfängt den aktuellen Stand über einen lokalen Socket bzw. eine Windows-Pipe. Sie stellt keine zweite Gateway-Verbindung her. Eine ausgeblendete Ansicht im Hauptfenster hindert dich nicht daran, `watch` bewusst zu starten. Du kannst dort keine Freigaben erteilen. Erfordert eine Aktion eine Bestätigung am Gerät, gelten weiterhin die Regeln des laufenden Agenten. Weitere Beispiele findest du mit `npx @0ps/mcp help live` und `npx @0ps/mcp help logo`.

## 0ps lokal einrichten

Beim ersten interaktiven Start deines eigenen Geräts oder bei der Anmeldung kannst du den Befehl `0ps` einrichten. In einem passenden lokalen GNOME Terminal fragt 0ps separat nach fehlenden Schriften für Logo, Codes und Meldungen. Enter überspringt die jeweilige Option. Die Auswahl gilt für dein Benutzerkonto. Das Menü lässt sich unabhängig von der Kopplung erneut öffnen.

```sh
npx @0ps/mcp setup
```

Mit deiner Zustimmung legt 0ps eine lokale Programmkopie im Unterordner `cli-app` neben der Standardkonfiguration ab. Der Starter liegt in `~/.local/bin/0ps`, auf Windows in `%USERPROFILE%\\.local\\bin\\0ps.cmd`. Falls dieser Ordner im PATH fehlt, zeigt 0ps die nötigen Schritte. Dein Shell-Profil und der Autostart bleiben unverändert. Bereits vorhandene fremde Befehle bleiben erhalten. Die frühere npx-Kurzform lässt sich nach Bestätigung ersetzen.

Mit Node.js ab Version 20 und dem Starter im PATH kannst du die CLI auch nach dem Leeren des npm-Caches verwenden. Für die Verbindung zum Gateway brauchst du weiterhin Internet.

```sh
0ps check
0ps folders
0ps --logo=demo
```

Auf deinen gekoppelten Geräten übernimmt die [Geräteaktualisierung](#meine-geräte-aktualisieren) auch die lokale CLI. Um nur die lokale CLI zu aktualisieren, beende nach Abschluss deiner Aufgaben den laufenden Agenten und nutze `npx @0ps/mcp@latest setup`. Eine neuere Version ersetzt die lokale Kopie nach Bestätigung und Signaturprüfung. Für die normale Benutzung gibt es keinen stillen Paketwechsel.

Mit `npx @0ps/mcp setup remove` entfernst du den lokalen Befehl. Die Programmdateien entfernt 0ps nur bei Übereinstimmung mit einer unabhängigen Kopie derselben Version. Kopplung, Schriften und Autostart bleiben erhalten. Für die Schriften gibt es separat `npx @0ps/mcp --logo-remove`.

## Laufende Terminalaufträge stoppen

Als Eigentümer eines persönlichen Geräts öffnest du **Geräte → Gerät bearbeiten → Laufende Aufträge**. Prüfe Programm, Startzeit und Auftrags-ID. Wähle **Stoppen** und bestätige den ausgewählten Auftrag. Andere Aufträge laufen weiter. Die Freigaben bleiben unverändert.

Mit **Not-Aus** schränkst du das ganze Gerät auf «Nur lesen» ein und forderst den Abbruch aller vom Agenten verwalteten Terminalaufträge an. Von deinen eigenen Rechten bleibt höchstens ein bereits vorhandenes Ordner-Leserecht. Für neue Schreib- und Terminalaufträge musst du die Rechte wieder erteilen.

Prüfe die Rückmeldung des Geräts. Bei einer fehlenden Bestätigung können Befehle noch laufen. Aktualisiere die Liste oder prüfe den Rechner direkt. Bereits ausgeführte Änderungen bleiben bestehen. Unabhängig gestartete Dienste sind vom Abbruch nicht erfasst.

### Wenn die Verbindung ausfällt

Der Agent versucht automatisch, die Verbindung wiederherzustellen. Zehn Sekunden nach der Anmeldung oder der letzten Antwort prüft er die Verbindung. Bleibt die Antwort aus, fragt er nach drei Sekunden erneut nach. Nach weiteren drei Sekunden ohne Antwort beendet er die Sitzung. Der erste neue Verbindungsversuch folgt etwa eine Sekunde später. Ist das Gateway weiterhin unerreichbar, folgen weitere Versuche mit wachsendem Abstand.

Nach dem Wiederverbinden übernimmt der Agent die aktuellen Rechte. Offene Rückfragen im Terminal aus der alten Sitzung verfallen. Ein bereits gestarteter Befehl kann weiterlaufen. Fehlt dir seine Antwort, prüfe zuerst die laufenden Aufträge und das Ergebnis auf dem Gerät, bevor du den Befehl erneut erteilst.

### Wenn der Agent ausfällt

Bei jedem verwalteten Terminalauftrag startet der Agent einen eigenen lokalen Prozesswächter. Endet der Agent, fordert der Wächter den Abbruch des zugehörigen Befehls und seiner erfassten Unterprozesse an. Das gilt auch, wenn du den Agenten mit Strg+C beendest. Ein reiner Verbindungsabbruch zum Gateway lässt laufende Aufträge bis zu ihrem Zeitlimit weiterlaufen. Ein am Gateway bestätigter Not-Aus wird bei der nächsten Verbindung erneut zugestellt, solange er noch offen ist.

Vor dem Start legt der Agent neben seiner Konfiguration eine leere Markierungsdatei an. Sie enthält weder Befehlszeile noch Ausgabe. Scheitert das Anlegen, startet der Befehl nicht. Ein Absturz des Wächters selbst oder ein fehlender Nachweis über das Prozessende kann einen unbestätigten Eintrag zurücklassen. Prüfe dann den Rechner direkt. Nach einem Neustart beendet der Agent keine Prozesse anhand alter Prozessnummern.

## Welcher Befehl hilft weiter?

### Meine Geräte

| Ziel | Befehl |
|---|---|
| Eigenes Gerät koppeln oder starten | `npx @0ps/mcp` |
| Einen einzelnen Ordner für dein Konto verbinden | `npx @0ps/mcp projects` und **Meine Geräte** wählen |
| Geräte und zugehörige Ordner mit Online-Status und Agent-Version ansehen | `npx @0ps/mcp open devices` |
| Kopplung, laufenden Agenten und Autostart prüfen | `npx @0ps/mcp status` |
| Laufende Aktivität in einem zweiten Fenster sehen | `npx @0ps/mcp watch` |
| Gateway und Terminal-Anmeldung testen | `npx @0ps/mcp check` |
| Eigene Ordner und lokale Teamfreigabe anzeigen | `npx @0ps/mcp folders list` |
| Aktive Rechte des eigenen Profils und des Teams prüfen | `npx @0ps/mcp folders check` |
| Nur den aktuellen Ordner prüfen | `npx @0ps/mcp folders check .` |
| Ordner mit Berechtigungsvorschau verwalten | `npx @0ps/mcp folders` |
| Einrichtung ohne Ausgabe von E-Mail-Adresse, Token oder Pfaden prüfen | `npx @0ps/mcp doctor` |

### Teams

| Ziel | Befehl |
|---|---|
| Projekte, Mitglieder und Freigaben verwalten | `npx @0ps/mcp open team` |
| Im Browser einen Projektordner einrichten | `npx @0ps/mcp projects` und **Teamgeräte** wählen |
| Ablauf mit Beispieldaten ansehen | `npx @0ps/mcp projects demo` |
| Team-Modus am Gerät im Terminal einrichten | `npx @0ps/mcp team` |
| Hilfe zum Team-Modus anzeigen | `npx @0ps/mcp team --help` oder `npx @0ps/mcp help team` |

**Dateien aus dem Teamchat übernehmen** · Öffne die Dateivorschau und wähle **Im Projekt speichern**. Wähle ein Projekt mit aktiver Schreibfreigabe und einen Ordner aus. Bestätige die neue Datei am Teamgerät. Bestehende Dateien bleiben unverändert. Für Bilder, PDF und unterstützte Medien brauchst du Agent 0.4.70 oder neuer. Die Grenze liegt bei 1 MB pro Datei. Ordnerabfragen und Speichern zählen zum Werkzeugkontingent. Wenn du die Nachricht löschst, bleibt die Kopie im Projekt erhalten.

**Der Agent läuft schon?** Wenn bereits ein Team-Ordner eingerichtet ist, öffnet `npx @0ps/mcp@latest team` den Assistenten zu deinem Gerät. Der laufende Agent bleibt verbunden. Mit `npx @0ps/mcp open team` gelangst du zur allgemeinen Teamübersicht. Bei `npx @0ps/mcp projects` kann der Agent für **Meine Geräte** weiterlaufen. Warte vor dem Wechsel in den Team-Modus, bis alle Aufgaben abgeschlossen sind.

- Beim Start im Terminal beendest du den Agenten dort mit **Strg+C**.
- Unter Linux prüft 0ps, ob die Prozessnummer zu einem bekannten systemd-Benutzerdienst gehört. Bei einem Treffer zeigt 0ps den passenden Stoppbefehl an. Du entscheidest, ob du ihn ausführst.
- Falls die Zuordnung unklar ist, prüfe mit `npx @0ps/mcp status`, wie der Agent gestartet wurde.

Starte anschliessend `npx @0ps/mcp team` und lass das Terminal für Rückfragen offen. Mit `npx @0ps/mcp team off` beendest du die lokale Freigabe bei gestopptem Agenten. Das Gerät bleibt mit deinem Konto gekoppelt. Bevor du den Hintergrunddienst wieder startest, beende einen im Terminal laufenden Agenten mit **Strg+C**.

Für eine abweichende Konfiguration ergänze bei weiteren Aufrufen wieder dieselbe Option `--config`. In den Beispielen werden keine persönlichen Pfade, Anmeldecodes oder Zugriffsoptionen wiederholt.

## Während der Bestätigung

Beim Koppeln und bei der Anmeldung im Browser zeigt das farbige Terminal die verbleibende Zeit. Bei einem kurzen Verbindungsproblem versucht 0ps es bis zum Ablauf der Anfrage automatisch erneut. Lass das Terminal offen. Wenn der Code abläuft, starte den angezeigten Befehl erneut und vergleiche den neuen Code.

## Was prüft 0ps?

`npx @0ps/mcp status` zeigt die lokal gespeicherten Einstellungen und ob der Agent läuft. Ob das Gerät mit dem Gateway verbunden ist, siehst du unter **Meine Geräte** mit `npx @0ps/mcp open devices`.

`npx @0ps/mcp check` prüft die Erreichbarkeit des Gateways und eine vorhandene Terminal-Anmeldung. Ist diese abgelaufen, bleibt dein Gerät gekoppelt. Mit `npx @0ps/mcp login` meldest du dich bei Bedarf erneut an.

## Eigene Ordner und Rechte

Mit `npx @0ps/mcp folders` verwaltest du die Ordner eines gekoppelten Geräts im Terminal. `npx @0ps/mcp folders list` zeigt nur den gespeicherten Stand. Auch bei umgeleiteter Ein- oder Ausgabe bleibt die Ansicht schreibgeschützt. Die Liste enthält deine lokalen Pfade.

1. Wähle **6** zum Durchsuchen. Mit **↑** und **↓** bewegst du die Auswahl. **→** öffnet einen Unterordner, **←** führt zum übergeordneten Ordner. **Enter** übernimmt die Auswahl in den Entwurf. **Esc** kehrt ins Menü zurück. Mit **1** kannst du auch direkt einen Pfad eingeben, etwa auf einem anderen Laufwerk oder bei einer gekürzten Liste.
2. **2** entfernt einen Eintrag aus der Liste. Alle Dateien bleiben auf dem Gerät. Mit **U** nimmst du jeweils die letzte Änderung im Entwurf zurück.
3. Mit **3** wählst du einen bereits gespeicherten Ordner fürs Team. Für einen Wechsel beendest du zuerst mit **4** die lokale Teamfreigabe. Der Ordner bleibt in deiner eigenen Liste.
4. **5** zeigt die Änderungen und die lokalen Rechte für Lesen, Schreiben und Shell. Läuft der Agent, warte laufende Aufgaben ab und beende ihn mit **Strg+C** im ursprünglichen Terminal oder stoppe den Dienst. Mit **0** verwirfst du den Entwurf.
5. Bestätige das Speichern. Für eine neue Teamfreigabe gibst du ausdrücklich `TEAM` ein. Starte danach mit `npx @0ps/mcp@latest`. Die Ordnerliste darf auch leer bleiben.

### Wer hat jetzt Zugriff?

Starte den Agenten nach dem Speichern. Wähle im Menü **7** oder öffne ein zweites Terminal und verwende `npx @0ps/mcp folders check`. Mit `npx @0ps/mcp folders check "./Mein Projekt"` prüfst du einen einzelnen Ordner. Im Menü gilt die Prüfung immer dem gespeicherten Profil, auch wenn du gerade einen Entwurf bearbeitest.

Für diese Abfrage brauchst du eine gültige Terminal-Anmeldung des Geräteeigentümers. Melde dich bei Bedarf mit `npx @0ps/mcp login` an. Die CLI sendet die Geräte-ID und die Terminal-Anmeldung an das gespeicherte Gateway. Der eingegebene Pfad bleibt auf dem Gerät. `folders list` funktioniert ohne Internet und ohne Anmeldung.

Die Anzeige ist eine Momentaufnahme der Regeln für dein Gerät und dessen Team-Ordner. Sie vergleicht die aktive Verbindung, Agent-Version, den Modus und die lokal geladenen Einstellungen mit den Gateway-Rechten. Bei Teammitgliedern zeigt sie gekürzte Kennungen und die Laufzeit der gültigen Freigaben. Die Prüfung öffnet keine Dateien und testet keine Schreibvorgänge. Dateisystemrechte, einzelne geschützte Dateien, andere Geräteprofile, direkte Freigaben an weitere Konten und separate Projekte sind damit nicht geprüft. Eine Shell-Freigabe bezieht sich hier nur auf das Startverzeichnis.

**Ungeprüft** kann etwa bei einer unterbrochenen Verbindung, einem älteren Agenten oder einem abweichenden Profil erscheinen. Der Befehl gibt bei einer unvollständigen Prüfung den Exitcode 1 zurück. Exitcode 0 bedeutet, dass die Prüfung abgeschlossen ist. Auch ein gesperrter Zugriff kann ein bestätigtes Ergebnis sein.

**Für die lokalen Ordnergrenzen brauchst du Agent 0.4.49 oder neuer.** Ältere Dienste können entfernte Ordner wieder freigeben. Aktualisiere einen vorhandenen Autostart-Dienst, bevor du ihn wieder verwendest. Prüfe die laufende Version mit `npx @0ps/mcp open devices`.

**Meine Geräte** kennzeichnet Ordner ohne Teamfreigabe in diesem Geräteprofil. **Teamgeräte** kennzeichnet den ausgewählten Projektordner. **Im Team** kennzeichnet dessen Unterordner. **Enthält Team** markiert einen übergeordneten Ordner, dessen übriger Inhalt in diesem Profil ohne Teamfreigabe bleibt. Entfernst du einen Unterordner aus der Liste, kann er über den Elternordner weiter erreichbar sein.

Projekte aus `npx @0ps/mcp projects` haben eigene Freigaben. Prüfe sie separat in der lokalen Browseransicht. Änderungen mit `folders` betreffen nur das ausgewählte Geräteprofil.

Die Vorschau verwendet den lokal gespeicherten Modus und die zuletzt gespeicherten Rechte. Prüfe die Mitglieder und ihre Freigaben mit `npx @0ps/mcp open team`. Der Teamzugriff braucht denselben Ordner im Gateway. Jede zulässige Teamänderung an Dateien erfordert deine lokale Bestätigung. Im Teammodus bleibt Not-Aus deaktiviert. Als Eigentümer kannst du [dein Gerät aktualisieren](#meine-geräte-aktualisieren), ohne den Team-Ordner neu freizugeben.

Für Ordnerzugriffe gilt der gemeinsame Bereich der lokalen Ordner und der vom Gateway freigegebenen Pfade. Ein neuer lokaler Eintrag erweitert die Gateway-Rechte nicht. Fehlt dort eine Freigabe, bestätige den Ordner beim nächsten Koppeln. Systemweite Rechte können Zugriffe ausserhalb der Ordner erlauben. Bei Shell-Befehlen begrenzt die Liste nur das Startverzeichnis.

### Ordner beim Start angeben

**`--allow` ersetzt beim Start die gesamte Ordnerliste.** Gib jeden Ordner, den du behalten möchtest, im selben Aufruf an. Ersetze `./A` und `./B` durch deine eigenen Ordner.

```sh
npx @0ps/mcp connect --allow ./A --allow ./B
```

`--scope` schlägt Rechte beim Koppeln vor. Bei einem bereits gekoppelten Gerät prüfst du die Rechte mit `npx @0ps/mcp open devices`. Mit `npx @0ps/mcp mode read-only` speicherst du den Lesemodus für den nächsten Agentenstart. Ein bereits laufender Agent behält bis dahin seinen bisherigen Modus. Die Option `--permission` gehört zu Support-Sitzungen.

## 0ps im Browser öffnen

Mit `npx @0ps/mcp open` öffnest du dein Dashboard. Der Befehl koppelt kein Gerät und ändert keine Freigaben. Wenn du nur den Link brauchst, verwende zum Beispiel `npx @0ps/mcp open team --no-browser`. Ohne interaktives Terminal gibt 0ps ebenfalls nur die Adresse aus.

| Befehl nach `npx @0ps/mcp` | Einstieg |
|---|---|
| `open console` | [Mein Konto](https://console.0ps.ch/) |
| `open team` | [Teams](https://team.0ps.ch/) |
| `open devices` | [Gekoppelte Geräte prüfen und entfernen](https://gateway.0ps.ch/geraete) |
| `open sessions` | [Terminal-Sitzungen prüfen und widerrufen](https://gateway.0ps.ch/einstellungen/sitzungen) |
| `open login` | [Im Browser anmelden](https://login.0ps.ch/) |
| `open admin` | [Verwaltung für berechtigte Konten](https://admin.0ps.ch/) |

Die Einstiege führen zu `gateway.0ps.ch`. Bei einem eigenen Gateway öffnet 0ps die entsprechende Seite direkt dort. Für die Anmeldung im Terminal bleibt `npx @0ps/mcp login` zuständig. Die lokale Projekteinrichtung startest du mit `npx @0ps/mcp projects`.

Bei einer neuen Terminal-Anmeldung mit eingerichtetem Passkey oder Authenticator bestätigst du nach Google oder dem E-Mail-Code zusätzlich im Browser. Vergleiche zuerst die Nummer mit deinem eigenen Terminal. Über **Andere Methode** kannst du zu einer bereits eingerichteten Authenticator-App oder einem einmaligen Backup-Code wechseln. Wenn deine Version diesen Schritt noch nicht unterstützt, starte `npx @0ps/mcp@latest login`.

Starte eine neue Anmeldung direkt im Terminal. Für eine neue Kopplung muss die Fehlerausgabe am Terminal bleiben, damit Vergleichscodes und private Links nicht in Protokolldateien geschrieben werden. Mit `--no-browser` öffnest du den Link selbst. Bereits gekoppelte Geräte können weiterhin im Hintergrund laufen.

**Rechte vergleichen** · Die Website zeigt dir vor der Kopplung die gewählten Ordner, Rechte und den Modus. Bei einem Bypass bestätigst du den Zugriff ohne einzelne Rückfrage ausdrücklich. Fügst du im Browser Ordner oder Rechte hinzu, fragt das Terminal vor der lokalen Aktivierung nochmals nach. Ohne Zustimmung startet keine Verbindung. Ein bereits angelegter Eintrag lässt sich mit `npx @0ps/mcp open devices` prüfen und entfernen.

**Widerruf prüfen** · `logout` löscht die lokale Anmeldung und behält die Gerätekopplung. Wenn das Gateway den Widerruf nicht bestätigt, prüfe mit `npx @0ps/mcp open sessions`, ob die Sitzung noch aktiv ist. Nach `unpair` prüfst du die Kopplung mit `npx @0ps/mcp open devices`. Bei ausstehender Bestätigung melden beide Befehle den Exitcode 1. Die lokale Änderung kann dann bereits erfolgt sein.

## Meine Geräte aktualisieren

Der Update-Hinweis in `check` und `status` bezieht sich auf die gerade aufgerufene CLI. Der laufende Agent kann eine andere Version verwenden. Prüfe seine Version mit `npx @0ps/mcp open devices`.

Öffne als Eigentümer **Meine Geräte → Aktualisieren** und bestätige deine Identität im Dashboard. Der Agent muss online sein. Ist er frei, sendet 0ps die Anfrage sofort. Ist er beschäftigt, erscheint **Update eingereiht**. 0ps wartet bis zu fünf Minuten, ohne laufende Aufgaben zu unterbrechen. Du kannst die Seite verlassen und den Status über die Gerätezeile wieder öffnen.

Sobald die Anfrage am Gerät erscheint, bleiben je nach Einstellung bis zu 45 Sekunden zum Bestätigen. Nach einem Verbindungswechsel, einer Ablehnung oder einem abgelaufenen Auftrag ist eine neue Bestätigung erforderlich. Erst die neu gemeldete Version bestätigt den erfolgreichen Wechsel. Teammitglieder und Support-Gäste können über ihre Freigabe kein Geräteupdate anfordern.

**Fernupdates** · Läuft auf dem dauerhaft gekoppelten Gerät bereits Version 0.4.64 oder neuer, kannst du ein Update standardmässig im Konto freigeben, auch im Teammodus. Jede Freigabe gilt nur für das gewählte Gerät und die angezeigte Version. Gespeicherte Einstellungen gelten weiter. Unter **Updates** kannst du für jede Installation eine zusätzliche Bestätigung am Gerät verlangen. Um diese Vorgabe zu lockern, musst du einmal am Gerät zustimmen. Bei vorübergehenden Projektverbindungen stehen diese Einstellungen nicht zur Verfügung.

**Automatische Updates** sind standardmässig ausgeschaltet. Du kannst sie unter **Einstellungen** für jedes deiner dauerhaft gekoppelten Geräte separat einschalten und dort wieder ausschalten. Falls du eine Bestätigung am Gerät verlangst, musst du diese zuerst unter **Updates** ändern. Die bisherige Freigabe für einmalige Fernupdates aktiviert keine Hintergrundupdates.

Mit eingeschalteten automatischen Updates prüft der Agent nach einer Minute Leerlauf und danach etwa alle sechs Stunden, ob 0ps eine neue Version freigegeben hat. Er prüft das signierte Paket und verbindet sich nach der Installation neu. Laufende Aufgaben haben Vorrang. Nach einer Änderung des Berechtigungsmodus oder einer neuen Kopplung prüfst du die Einstellung erneut.

**Umstieg von älteren Versionen** · Für das erste Update gelten noch die Regeln des laufenden Agenten. Bestätige die Installation auch am Gerät, falls er danach fragt. Ab Version 0.4.60 entfällt diese Rückfrage, wenn du die Installation nach der Kontobestätigung schon am Gerät zugelassen hast.

**Im Teammodus** bietet die Geräteansicht das Browser-Update an, sobald der laufende Agent diese Funktion für den Eigentümer meldet. Ältere Teamagenten benötigen einmalig den manuellen Wechsel unten. Der Start von `npx @0ps/mcp@latest team` allein ersetzt keinen laufenden Agenten. Lass die Teamfreigabe bestehen. Prüfe nach dem Wechsel die Agentenversion unter **Meine Geräte** und die Freigaben mit `npx @0ps/mcp@latest folders check`. Für Geräte ohne Team-Modus ist das Browser-Update ab Agent 0.4.35 verfügbar.

Für ein manuelles Update auf deinem eigenen, bereits gekoppelten Gerät warte, bis alle Aufgaben abgeschlossen sind. Führe im selben Benutzerkonto diesen Befehl ohne weitere Optionen aus.

```sh
npx @0ps/mcp@latest update
```

Der Befehl behält die Kopplung und die bisherigen Rechte. Er aktualisiert auch vorhandene, von 0ps verwaltete Autostart- und CLI-Kopien.

**Windows mit laufendem Agenten** · Öffne ein zweites Terminal für den Update-Befehl. Wähle **1** für die Geräteansicht im Browser. Bestätige dort das Update und bei Rückfrage auch am Gerät. Für ältere Versionen oder wenn die Schaltfläche fehlt, wähle **2**. Bestätige die Prüfung des Pakets. Erst wenn «Paket geprüft» erscheint und alle Aufgaben abgeschlossen sind, drücke im **bisherigen** Agentenfenster Strg+C. Bei Autostart beendest du stattdessen die Aufgabe «LocalBridge» in der Aufgabenplanung. Das zweite Fenster wartet bis zu drei Minuten und verbindet sich dann automatisch. Strg+C im zweiten Fenster bricht das Warten ab. Bei einem geänderten Profil oder einem zwischenzeitlichen Neustart prüfst du den Status erneut.

**Linux mit laufendem Agenten** · Öffne für den Update-Befehl ein zweites Terminal. Bestätige dort die Paketprüfung, sobald 0ps den laufenden Agenten erkannt hat. Lass den Agenten im bisherigen Terminal weiterlaufen, bis «Paket geprüft» erscheint und alle Aufgaben beendet sind. Dann beendest du ihn dort mit Strg+C. Das zweite Terminal wartet bis zu drei Minuten und verbindet sich automatisch. Bei einem verwalteten Dienst folgst du den Hinweisen für diesen Dienst.

Auf anderen Systemen beendest du den alten Agenten vor dem manuellen Update regulär. Bei einem manuell gestarteten Agenten drückst du dazu im bisherigen Terminal Strg+C.

Ein zweiter normaler Start lässt den laufenden Agenten unverändert. Die angezeigte CLI-Version gehört zu diesem Aufruf. Die zuletzt gemeldete Agentenversion findest du im Dashboard unter **Meine Geräte**.

Unter **Meine Geräte** öffnet die Versionsnummer die Funktionsübersicht. «Zuletzt gemeldet» bezeichnet den letzten bekannten Stand. Bei fehlenden Angaben kannst du auf einem verbundenen Gerät mit Lesefreigabe die Diagnose starten. Falls eine dort bestätigte Funktion im KI-Chat fehlt, aktualisiere die Toolliste im Chat.

Beim Update über das Dashboard prüft 0ps Signatur und Paketinhalt der freigegebenen Version von `@0ps/mcp` aus der npm-Registry. Anschliessend verbindet sich der Agent neu. Ohne Autostart startest du das Gerät mit dem eingerichteten Befehl `0ps` oder mit `npx @0ps/mcp@latest`.

## Änderungen prüfen und rückgängig machen

Bei eigenen Geräten zeigt der Agent vor einer lokalen Freigabe eine kurze Vorschau für Schreiben, Bearbeiten, Kopieren, Verschieben und Löschen. Im Bypass-Modus bleibt die gewählte Freigaberegel bestehen. Hat sich die Datei seit der Prüfung geändert, bricht 0ps ab. Lies sie dann neu und prüfe die Änderung nochmals.

**Sicherungen sind standardmässig aus.** Wenn noch kein RAW-Passwort eingerichtet ist, setze es auf dem Gerät mit `npx @0ps/mcp raw-passwort` und starte den Agenten neu. Bewahre dein bisheriges Passwort auf. Ältere Sicherungen benötigen weiterhin das ursprüngliche Passwort.

1. Wähle unter **Geräte → Wiederherstellung** dein eigenes verbundenes Gerät. Aktiviere die Sicherungen und bestätige die Einstellung am Gerät. Vorgeschlagen sind 7 Tage und 100 MiB. Einstellbar sind 1 bis 90 Tage und 1 bis 1024 MiB.
2. Entschlüssle die Liste im Browser mit dem RAW-Passwort. Wähle eine einzelne Änderung oder die verfügbaren Sicherungen einer Aufgabe. Kontrolliere die Vorschau.
3. Fordere die Wiederherstellung an und bestätige deine Identität im Dashboard. Vergleiche den Prüfcode mit der Anzeige im Terminal oder im lokalen Dialog. Nur bei Übereinstimmung bestätigen. Ohne Bestätigung am Gerät bleibt der Dateistand erhalten.

Der Agent sichert reguläre Dateien in freigegebenen Ordnern bis 8 MiB je Datei. Ordner, geschützte Pfade, Terminalbefehle, Team- und Supportaktionen sind ausgenommen. Die Vorschau kann sich bei grossen, binären oder vertraulichen Inhalten auf Metadaten beschränken. Dateien, die erst durch die zurückgenommene Aktion entstanden sind, kommen in den Papierkorb. Eine Gruppe kann höchstens 64 Dateipfade und 64 MiB an alten und aktuellen Dateiinhalten umfassen.

Maximal 100 Sicherungen bleiben verschlüsselt auf dem Gerät. Das Dashboard erhält die Liste und Vorschau verschlüsselt. Der Agent prüft Alter und Speicherverbrauch beim Sichern, beim Zugriff und bei aktiver Verbindung etwa jede Stunde. Deaktivieren beendet neue Sicherungen. Vorhandene Einträge unterliegen weiter den eingestellten Grenzen. Bei einem Geräteverlust sind auch die lokalen Sicherungen verloren.

## Support erhalten

```sh
npx @0ps/mcp diagnose
```

Lass das Terminal im Hintergrund offen. Der lokale Assistent öffnet sich im Browser. Dort kannst du den Support-Code kopieren, die helfende Person prüfen und Anfragen beantworten. Der Verlauf zeigt die letzten Entscheidungen in diesem Tab. Auch `npx @0ps/mcp support` öffnet diesen Assistenten.

1. **Anliegen wählen.** Du kannst 0ps einrichten, einen langsamen Rechner oder Internetprobleme untersuchen oder Hilfe mit Dateien anfordern. Für die Diagnose musst du keinen Ordner teilen.
2. **Freigabe festlegen.** Wähle nur die nötigen Ordner ohne vertrauliche Inhalte. Standardmässig ist nur Lesen erlaubt. Mit „Lesen und bearbeiten“ darf die helfende Person dort auch Ordner anlegen sowie Textdateien erstellen und ändern. Löschen und Terminalbefehle sind ausgeschlossen.
3. **Dauer und Bestätigung wählen.** Bei „Vor jeder Aktion“ kannst du 15, 30, 60 oder 120 Minuten wählen oder die Sitzung bis zum Beenden offen lassen. Jede Anfrage braucht innerhalb von 30 Sekunden dein Ja. Bei „Nur beim Start der Sitzung“ darf der Support die gewählten Aktionen nach deiner Freigabe bis zu 60 Minuten lang ohne weitere Rückfrage ausführen.
4. **Auswahl prüfen und Code erzeugen.** Gib den Einmalcode nur an die Person weiter, die du selbst kontaktiert hast. Sie meldet sich bei [Support](https://gateway.0ps.ch/support) an und gibt den Code ein. Vergleiche ihre E-Mail-Adresse und erlaube die Sitzung nur, wenn die Adresse stimmt. Der Code gilt fünf Minuten.
5. **Support beenden.** Nutze „Support beenden“ oder drücke Strg+C im Terminal. Ein Verbindungsabbruch beendet die Freigabe ebenfalls. Den Browser-Tab zu schliessen reicht dafür nicht aus. Bereits geteilte Daten können bei der helfenden Person oder ihrer KI verbleiben. Die Kopplung mit deinem Konto bleibt unverändert.

Ohne Browser startest du die Diagnose mit `npx @0ps/mcp diagnose --no-browser` oder die Dateifreigabe mit `npx @0ps/mcp support --no-browser`.

## Eigene Ordner und Teamprojekte im Browser einrichten

Starte auf dem Computer mit dem Ordner und einer grafischen Oberfläche. Du brauchst dafür keine Gerätekopplung. Lass das Terminal und die lokale Seite offen.

- **Mit Teamvorauswahl** öffnest du in 0ps **Teams → dein Team → Teamgeräte**. Führe den dort angezeigten Befehl aus. Die Option `--team` mit der Team-ID wählt das Team vor. Die Vorauswahl allein gewährt niemandem Zugriff.
- **Ohne Vorauswahl** verwendest du `npx @0ps/mcp projects`. Unter Windows funktioniert in PowerShell und CMD `npx.cmd @0ps/mcp projects`.

1. Melde dich bei Bedarf im Terminal mit Google oder E-Mail-Code an. **Ohne Konto** kannst du Ordner in einer getrennten lokalen Liste vorbereiten. Diese Liste wird später nicht automatisch übertragen.
2. Wähle den Ordner und gib einen Namen ein. Ohne Vorauswahl entscheidest du dich für **Meine Geräte** oder **Teamgeräte**. Hast du den Befehl aus **Teamgeräte** verwendet, prüfe das vorausgewählte Team. Fehlt es, kontrolliere die Anmeldung und wähle **Teams neu laden**.
3. Lege Rechte und Dauer fest. Prüfe unter **Auswahl prüfen** die Angaben und wähle **Lokal speichern**. Damit ist noch kein Zugriff aktiv.
4. Wähle **Mit Konto verbinden** und prüfe den Ordner im Terminal. Bestätige im Terminal mit **j** und **Enter**. Im Browser siehst du die verbleibende Zeit. Nach 60 Sekunden kannst du **Mit Konto verbinden** erneut wählen. Name und Ordnerpfad werden ans Konto übermittelt.
5. Bei einem neuen Teamprojekt öffne **Teamzuordnung im Konto prüfen**. Bestätige **Projekt hinzufügen** im richtigen Konto. Kehre zum lokalen Tab zurück. Die Ansicht prüft die Zuordnung. Bei Bedarf wählst du **Mit Konto abgleichen**.

Ordner ohne Teamfreigabe findest du unter **Meine Geräte**. Nur bei Teams gibt es den Bereich **Projekte**. Der Team-Modus eines Geräts gibt andere Ordner nicht automatisch frei.

**Vom eigenen Ordner zum Teamprojekt** · Öffne in der lokalen **Ordnerliste** den Ordner über **Ansehen → Für ein Team einrichten**. Wähle bei einer aktiven Verbindung **Ordnerverbindung trennen**. Die Ordnerauswahl bleibt erhalten. Lege die Teamrechte neu fest und bestätige im Terminal und im Konto wie oben beschrieben. Bis zur Bestätigung im Konto kannst du den Wechsel über **Änderung verwerfen** rückgängig machen. Eine zuvor getrennte Ordnerverbindung startest du bei Bedarf erneut.

Unter **Schritte** siehst du, was während der Sitzung passiert ist. **Verbindung trennen** beendet den Zugriff. Mit **Strg+C** beendest du die lokale Einrichtung. Beim nächsten Start öffnest du deinen gespeicherten Ordner über **Ordnerliste** und **Ansehen**.

## Gemeinsam an einem Projekt arbeiten

### Alternative für den Team-Modus im Terminal

Auf dem Rechner, der das Projekt bereitstellt, startet der Geräteinhaber einmal den Agenten.

```sh
npx @0ps/mcp team
```

1. Wähle einen eigenen Projektordner ohne Zugangsdaten und bestätige die Team-Freigabe lokal. Für ein bereits gekoppeltes Gerät stehen nur freigegebene Ordner zur Wahl. Home, Laufwerkswurzeln, versteckte Ordner und symbolische Links sind ausgeschlossen.
2. Bei einem neuen Gerät wähle **Nur lesen** (Standard) oder **Vor Änderungen fragen**. Bestätige die Kopplung mit deinem eigenen Konto. Bereits gekoppelte Geräte behalten die bisherigen Rechte für dein Konto.

**Weiter im Browser** – Die lokale Ordnerwahl allein erteilt noch keine Mitgliedsrechte. Öffnet sich der Browser nicht, kopiere den angezeigten Link.

1. **Team wählen** – Klicke bei einem eigenen Team auf **Auswählen** oder wähle **Team erstellen**.
2. **Projekt zuordnen** – Vergleiche Gerät und Ordner mit dem Terminal. Fehlt das passende Projekt, wähle **Projekt hinzufügen**. Verwende genau den lokal ausgewählten Ordner.
3. **Zugriff prüfen** – Lade unter **Mitglieder** Personen ein. Jedes Mitglied nutzt sein eigenes Konto und beantragt Zugriff. Prüfe die Rechte einzeln unter **Anfragen und Freigaben**. Gib niemals einen Kopplungscode weiter.

**Zurück im Terminal** – Lass das Agentenfenster offen. Prüfe die Mitgliedsrechte mit `npx @0ps/mcp folders check` in einem zweiten Terminal. Falls die Terminal-Anmeldung fehlt oder abgelaufen ist, führe dort vorher `npx @0ps/mcp login` aus. Läuft der Agent bereits und bist du im Terminal angemeldet, kannst du die Prüfung direkt im Assistenten mit **j** starten. Die Prüfung ändert keine Freigaben.

Jede Änderung durch ein Teammitglied braucht zusätzlich dein OK am Server. Ohne interaktives Terminal sind Team-Schreibzugriffe gesperrt. Teamzugriff umfasst keine Shell. Stoppe vor Änderungen der lokalen Freigabe den laufenden Agenten. Mit `npx @0ps/mcp team off` deaktivierst du den Teamordner und behältst die Kopplung mit deinem Konto. Widerrufe bestehende Freigaben im Gateway.

## KI-Chat einrichten

Öffne die [Anleitung](https://gateway.0ps.ch/anleitung). Prüfe, ob dein KI-Chat externe MCP-Server mit OAuth unterstützt. Nutze die MCP-Adresse
`https://gateway.0ps.ch/mcp` und OAuth mit demselben 0ps-Konto. Lass im Chat `list_devices` ausführen.

Für lokale Desktop-Apps kannst du in einem zweiten Terminal die Einrichtung starten.

```sh
npx @0ps/mcp bind
```

Prüfe vor der Bestätigung die erkannten Apps und die angezeigten Pfade. Mit `bind cursor`, `bind codex` oder `bind chatgpt` wählst du gezielt eine App.
ChatGPT Desktop und Codex teilen die lokale Konfiguration auf demselben Codex-Host.
Cursor verwendet eine eigene Datei. `bind claude` zeigt die manuelle Einrichtung.

Vor einer Änderung sichert 0ps bestehende Konfigurationsdateien im selben Ordner. Behandle diese Kopien vertraulich.
Die App übernimmt die Anmeldung. 0ps trägt dafür nur die Serveradresse ein.
Öffne die App erneut und melde dich über OAuth an.

## Terminal-Logo und Vergleichscodes

Mit `npx @0ps/mcp --logo` siehst du nur das Logo. Mit `npx @0ps/mcp --logo=demo` prüfst du zusätzlich die Darstellung von Vergleichsnummer, Gerätecode und Ergebnisanzeigen mit festen Beispieldaten. Der Agent startet dabei nicht. Die Vorschau braucht weder ein Konto noch eine Kopplung.

Beim Koppeln siehst du den Gerätecode in zwei Vierergruppen. Die Terminal-Anmeldung zeigt zwei Dreiergruppen, der Supportcode drei Vierergruppen. Violett und Türkis helfen beim Vergleich mit der Anzeige im Browser. Prüfe jede Gruppe und bestätige nur, wenn alle Zeichen übereinstimmen. Zum Kopieren kannst du die einzelne Codezeile markieren.

Wenn das System den Browserstart annimmt, bleibt der Anmeldelink im Terminal verborgen. Falls sich kein Fenster öffnet, brich mit Strg+C ab und wiederhole die Anmeldung mit `npx @0ps/mcp login --no-browser`. Der Link steht dann auf einer eigenen Zeile. Behalte ihn für dich.

### Automatische Anzeige und eigene Auswahl

0ps wählt die Darstellung für Logo, Vergleichsnummer, Gerätecode und Meldungen jeweils nach dem verfügbaren Platz. So kann ein kleines Fenster die Vergleichsnummer bereits als Bild zeigen, während das Logo noch als Schriftzug erscheint. Die automatische Erkennung stellt keine Rückfragen und speichert keine Einstellungen. So kann sich die Anzeige beim nächsten Aufruf an ein grösseres Fenster oder eine neuere Terminalversion anpassen.

| Was möchtest du tun? | Befehl |
| --- | --- |
| Anzeige testen, Raster wählen oder die Auswahl zurücksetzen | `npx @0ps/mcp --logo-setup` |
| Gespeicherte Auswahl und Hinweise für dieses Fenster prüfen | `npx @0ps/mcp --logo-status` |
| Beispiele ansehen, ohne etwas zu speichern | `npx @0ps/mcp --logo=demo` |

Im Menü öffnet **1** die Vorschau mit dem Beispielcode `A4HX-N27K`. Nur eine Bestätigung ändert die bisherige Wahl. **2** speichert das Raster. **3** stellt die automatische Auswahl für dieses Terminal wieder her. In der Windows-Eingabeaufforderung und in PowerShell funktioniert auch `npx.cmd` anstelle von `npx`.

Deine manuelle Auswahl bleibt lokal neben der Standardkonfiguration gespeichert, getrennt nach Betriebssystem und Terminaltyp. Windows Terminal und iTerm2 unterscheiden zusätzlich ihre Profile, sofern sie eine Profilkennung melden. Windows und WSL bleiben getrennt. Neue Tabs desselben Profils übernehmen die Auswahl. Die Datei enthält nur die Anzeigeoption. Kopplung, Shell-Profil und Autostart bleiben unverändert.

Wenn das Fenster zu klein ist, verwendet 0ps vorübergehend eine einfachere Darstellung. Ein gesetztes `OPS_LOGO` hat Vorrang, auch bei `auto`. Bei umgeleiteter Ausgabe, in CI, über SSH oder in tmux sendet die Automatik keine Bildsequenzen. 0ps sendet keine Abfragen an das Terminal. In GNOME Terminal genügt die aktive Logo-Schrift für das glatte Original. Für den Beispielcode wählt 0ps die Darstellung unabhängig davon.

| Terminal | Automatische Darstellung | Mindestgrösse |
| --- | --- | --- |
| Windows Terminal ab 1.22 unter Windows mit erkannter Version | SIXEL für das Logo, grosse Ergebnismeldungen ab 56 × 24 | 72 × 22 |
| GNOME Terminal ab VTE 0.68 mit 256 Farben und bestätigter Logo-Schrift | Glattes Original | 56 × 24 |
| GNOME Terminal ab VTE 0.68 mit 256 Farben ohne aktive Code-Schrift | Vergleichsnummer mit diagonalen Konturen | 56 × 18 |
| Klassische Windows-Konsole mit 24-Bit-Farben und Halbblockzeichen | Logo und Vergleichsnummer mit abgestuften Kanten | 63 × 24 |
| Kitty und Ghostty mit eigener TERM-Kennung | Transparentes PNG über das Kitty-Grafikprotokoll | 50 × 22 |
| iTerm2 und WezTerm | Transparentes PNG als Inline-Bild | 50 × 22 |
| foot und foot-direct | SIXEL-Grafik | 72 × 22 |

Wenn das Original nicht verfügbar ist, wählt die CLI nach der Fenstergrösse. In GNOME Terminal zeigt `--logo-status` die aktuelle Automatik-Auswahl. Das grosse Mosaik erscheint nur auf Wunsch mit `OPS_LOGO=mosaic`. Für die native Windows-Konsole gelten die Abstufungen im nächsten Abschnitt.

| Platz im Terminal | Anzeige |
| --- | --- |
| Ab 62 × 24 | Tornado und Schriftzug als Blockgrafik in der Vordergrundfarbe des Terminals mit violettem Farbverlauf |
| Ab 34 × 18 | Kompakter Schriftzug mit violettem Schrägstrich in der Null |
| Kleiner, ohne UTF-8 oder bei umgeleiteter Ausgabe | Nur `0ps` |

Bei SIXEL passt die Vergleichsnummer ab 42 × 18 als Bild ins Fenster. Für den Gerätecode sind es 54 × 21 und für den Supportcode 84 × 21. Darunter bleibt die kopierbare Codezeile erhalten. Die PNG-Ausgabe enthält ausschliesslich das öffentliche Logo.

### Windows und macOS

Die CLI nutzt die Fähigkeiten des Terminals automatisch. Du brauchst auf Windows und macOS keine zusätzliche Logo-Schrift. Die Befehle `--logo-install` und `--logo-remove` zeigen dort Hinweise an und verändern keine Dateien.

**Unter Windows entscheidet das Terminalfenster über die Grafik.** CMD und PowerShell lassen sich sowohl in der klassischen Windows-Konsole als auch in Windows Terminal öffnen.

1. Prüfe im betroffenen Fenster mit `npx.cmd @0ps/mcp --logo-status`, welche Darstellung 0ps gewählt hat.
2. Teste Logo, Vergleichscodes und Meldungen mit `npx.cmd @0ps/mcp --logo=demo`. Die Vorschau verwendet Beispieldaten. Unter den grossen Zeichen steht der kopierbare Code.
3. In der klassischen Konsole mit 24-Bit-Farben zeigt 0ps ab 63 × 24 feinere Konturen. Das grosse Logo passt ab 80 × 30. Für die Vergleichsnummer, Codes und Ergebnismeldungen berechnet 0ps die Farbabstufungen direkt aus den Zeichen des Bildmodus. Ab 78 × 24 passt auch der Gerätecode in dieser Darstellung ins Fenster, ab 119 × 24 der Supportcode. Wenn deine Konsole keine Halbblockzeichen darstellt, wähle mit `OPS_LOGO=blocks` volle Farbflächen.

Für das Originalbild muss das aktuelle Fenster in Windows Terminal laufen. Eine Installation allein ändert die Darstellung in der klassischen Konsole nicht. Öffne [Windows Terminal ab 1.22](https://devblogs.microsoft.com/commandline/windows-terminal-preview-1-23-release/) und darin eine Eingabeaufforderung oder PowerShell. Bei mindestens 72 Spalten und 22 Zeilen kannst du die Bildausgabe mit `npx.cmd @0ps/mcp --logo=sixel` testen. Bei automatischer Auswahl prüft 0ps die Version von Windows Terminal über die übergeordneten Prozesse der CLI. Dazu startet es bei Bedarf einmal pro Aufruf die lokale Windows PowerShell ohne Profil und liest Prozessname, Startzeit, Programmpfad und übergeordnete Prozess-ID. Wenn die Prüfung fehlschlägt oder zu lange dauert, bleibt das Raster aktiv. Der einmalige Test mit `--logo=sixel` speichert keine Einstellung. Mit `npx.cmd @0ps/mcp --logo-setup` kannst du die Darstellung für das aktuelle Profil speichern.

| Was möchtest du in diesem Fenster tun? | Eingabeaufforderung (CMD) | PowerShell |
| --- | --- | --- |
| Originalbild nach erfolgreicher Vorschau aktivieren | `set "OPS_LOGO=sixel"` | `$env:OPS_LOGO='sixel'` |
| Kästchen im Logo durch volle Farbflächen ersetzen | `set "OPS_LOGO=blocks"` | `$env:OPS_LOGO='blocks'` |
| Automatische Auswahl wiederherstellen | `set "OPS_LOGO="` | `Remove-Item Env:OPS_LOGO` |

**Der Befehl fehlt?** Wenn `0ps check` nach dem Einrichten fehlschlägt, öffne ein neues Fenster und prüfe mit `where.exe 0ps`, ob Windows den Starter findet. Fehlt er, zeigt `npx.cmd @0ps/mcp setup` den Pfad für deine Benutzervariablen. Bis dahin funktioniert `npx.cmd @0ps/mcp check`. Wenn auch `npx.cmd` fehlt, prüfe mit `node --version` und `where.exe npx.cmd` deine Node.js-Installation mit npm. In WSL verwendest du `npx` ohne `.cmd`.

**WSL** · Öffne deine Linux-Distribution direkt in Windows Terminal. Prüfe in WSL mit `node --version` und `command -v npx`, ob Node.js ab Version 20 und npm für Linux verfügbar sind. Mit `npx @0ps/mcp --logo-status` prüfst du das aktuelle Fenster. Verwende in WSL die Linux-Befehle. Die Windows-Kopplung bleibt getrennt.

In WSL belegt die Sitzungskennung von Windows Terminal allein keine Bildunterstützung. 0ps verwendet deshalb das Raster. Ab Windows Terminal 1.22 kannst du mit `npx @0ps/mcp --logo-setup` das Originalbild testen und deine Auswahl für WSL speichern. Siehst du es, zeigt `OPS_LOGO=sixel npx @0ps/mcp --logo=demo` auch die Codes und Ergebnistexte als Bild. Für die laufende Sitzung verwende `export OPS_LOGO=sixel`. Mit `unset OPS_LOGO` gilt wieder deine gespeicherte Auswahl oder die Automatik. Um eine gespeicherte Auswahl zurückzusetzen, wähle unter `npx @0ps/mcp --logo-setup` die Option **3**. In tmux, GNU Screen oder dem integrierten VS-Code-Terminal bleibt der Bildmodus aus.

**macOS** · Öffne die Vorschau mit `npx @0ps/mcp --logo`. In Apple Terminal siehst du eine Blockgrafik. iTerm2, WezTerm und Ghostty können das transparente PNG direkt anzeigen. Falls nur `0ps` erscheint, prüfe die Fenstergrösse und die UTF-8-Einstellung des Terminalprofils.

### Glatte Darstellung in GNOME Terminal unter Linux

GNOME Terminal zeichnet ab VTE 0.68 mit UTF-8 und mindestens 256 Farben die diagonalen Konturen auch ohne Zusatzschrift. Das funktioniert für die Vergleichsnummer ab 56 × 18, für den Gerätecode ab 76 × 21 und für den Supportcode ab 116 × 21. Der Punkt in der Null unterscheidet sie vom Buchstaben O.

Mit `--logo-install` installierst du die beiden optionalen 0ps-Schriften für dein Benutzerkonto. Hast du die Logo-Schrift schon, ergänzt derselbe Befehl nur die Schrift für Codes und abschliessende Meldungen. Mit `--logo-status` prüfst du, welche Schriften in deiner Sitzung bereit sind.

```sh
npx @0ps/mcp@latest --logo-install
npx @0ps/mcp@latest --logo-status
```

Beide Schriften verwenden ausschliesslich für diesen Zweck reservierte Zeichen. Deine normale Terminalschrift und dein Profil bleiben unverändert. Die CLI schreibt die Dateien nach deiner Bestätigung oder mit `--logo-install` nach `~/.local/share/fonts/0ps-terminal/` oder in den entsprechenden Ordner unter `$XDG_DATA_HOME`.

**Läuft GNOME Terminal schon während der Installation?** Du kannst in allen offenen Tabs weiterarbeiten. Neue Tabs und Fenster können denselben Schriftcache verwenden. Sobald deine Aufgaben abgeschlossen sind, beende GNOME Terminal vollständig und öffne es wieder. Prüfe die Vorschau mit `npx @0ps/mcp@latest --logo=demo`.

Die CLI nutzt die Schrift, wenn Fontconfig sie erkennt und der lokale GNOME-Terminalprozess nach der Installation gestartet wurde. Ab 56 Spalten und 24 Zeilen erscheint das kleine Logo, ab 80 Spalten und 25 Zeilen das grosse. In älteren oder nicht erkennbaren Sitzungen bleibt die Grössenauswahl für die Ersatzgrafik aktiv. Über SSH bleiben beide Schriften ausgeschaltet. Die glatte Vergleichsnummer benötigt mindestens 41 Spalten und 18 Zeilen. Für den Gerätecode sind es 55 Spalten und 21 Zeilen, für den Supportcode 85 Spalten und 21 Zeilen. In knappen Fenstern bleibt die kopierbare Textzeile erhalten.

Die Grafik ist auf Zeichenfelder von 10 × 20 Pixeln abgestimmt. Bei feinen horizontalen Streifen kannst du mit `OPS_LOGO_GRID=19 npx @0ps/mcp@latest --logo` die Variante für 10 × 19 Pixel testen. Bei hellem Hintergrund hilft `OPS_THEME=light`.

Mit `npx @0ps/mcp@latest --logo-remove` entfernst du die unveränderten 0ps-Schriften wieder. Fremde oder veränderte Dateien bleiben erhalten.

### Darstellung selbst wählen

Die folgenden Beispiele gelten für Bash und Zsh. Für CMD und PowerShell nutze die [Windows-Befehle](#windows-und-macos).

Wenn die Grafik fehlt oder Zeichen falsch erscheinen, kannst du die Ansicht für einen einzelnen Aufruf vorgeben.

```sh
OPS_LOGO=blocks npx @0ps/mcp --logo
OPS_LOGO=compact npx @0ps/mcp --logo
OPS_LOGO=text npx @0ps/mcp --logo
OPS_LOGO=mosaic npx @0ps/mcp --logo
OPS_LOGO=sixel OPS_THEME=dark npx @0ps/mcp --logo
```

`OPS_LOGO=auto` ist die Voreinstellung. Mit `blocks` siehst du die Blockgrafik und mit `compact` den Schriftzug. Die Mindestgrösse gilt auch für die Vorschau. Über `text` und `mosaic` kannst du die früheren Darstellungen weiterhin auswählen. Verwende `sixel`, `kitty` oder `iterm` nur, wenn dein Terminal das entsprechende Bildformat unterstützt. Bei xterm lässt sich der SIXEL-Modus nicht zuverlässig aus der Kennung erkennen. Mit `OPS_THEME=dark` oder `OPS_THEME=light` kannst du den Hintergrund vorgeben. `NO_COLOR=1` schaltet Farben und Bilder aus. `OPS_PLAIN=1` reduziert das Logo auf den Text `0ps`.

## Weitere Befehle

| Befehl nach `npx @0ps/mcp` | Funktion |
|---|---|
| `--no-browser` | Bei Support nur das Terminal verwenden, beim Koppeln den Link selbst öffnen |
| `support` | Hilfe für einen Ordner anfragen, jede Leseanfrage einzeln bestätigen |
| `projects` | Einzelnen Ordner im Browser mit deinem Konto verbinden oder als Teamprojekt einrichten |
| `team` | Team-Modus am Gerät im Terminal einrichten |
| `team off` | Lokale Team-Freigabe deaktivieren |
| `--allow ~/Projekte --mode read-only` | Ersten Ordner und Lesezugriff vorgeben |
| `status` | Lokale Kopplung und Dienststatus prüfen |
| `check` | Verbindung prüfen |
| `update` | [Eigenen Agenten aktualisieren](#meine-geräte-aktualisieren) mit `npx @0ps/mcp@latest update` |
| `doctor` | Lokale Einrichtung und Gateway diagnostizieren |
| `login` | Optional mit Google oder E-Mail-Code im Terminal anmelden |
| `logout` | Terminal-Sitzung beenden, Kopplung behalten |
| `unpair` | Kopplung entfernen. Für den Widerruf am Gateway zuerst anmelden |
| `setup` | [Lokalen Befehl und Schriften einrichten](#0ps-lokal-einrichten) |
| `install` | Autostart im Hintergrund einrichten |
| `raw-passwort` | Lokales Passwort für verschlüsselte Details einrichten |
| `help` | Alle Befehle und Optionen anzeigen |

## Berechtigungen

- **ask** fragt vor Änderungen und Befehlen.
- **read-only** blockiert Änderungen und Befehle lokal.
- **custom** trennt die Regeln für Lesen, Schreiben und Befehle.
- **folder-bypass** verzichtet innerhalb der freigegebenen Ordner auf lokale Rückfragen.
- **system-bypass** kann nach ausdrücklicher Freigabe von Systemrechten auf weitere Bereiche des Rechners zugreifen. Prüfe solche Freigaben besonders sorgfältig.

Befehle brauchen eine gesonderte Freigabe. Kontrolliere die wirksamen Rechte auf der Geräteseite.
Wenn ein Code abläuft, starte den Agenten erneut. Bei abgelehntem Gerätezugriff prüfe zuerst die Kopplung unter [Geräte](https://gateway.0ps.ch/geraete).

## Quelltextsuche und gezielte Ausschnitte mit `focus`

Die erweiterten Funktionen werden in `get_capabilities` als `features.sourceSearch` und
`features.scopedFocus` gemeldet. Ältere Agenten können `focus` ignorieren. Die normale
Inhaltssuche bleibt auf Dokumente beschränkt. Gib für Quelltext die gewünschten
Dateiendungen ausdrücklich in `extensions` an. Unterstützt werden `ts`, `tsx`, `js`,
`jsx`, `mjs`, `cjs`, `mts`, `cts`, `py`, `go`, `rs` und `css`. Quelltexte müssen gültiges
UTF-8 ohne Nullbytes sein. Prüfe `scanned`, `errors`, `total` und die Seitengrenze.
Der Suchlauf berücksichtigt Dateien bis 20’000’000 Byte.

Für eine Funktionsfrage kann `search_file_contents` etwa diese Argumente verwenden.

```json
{"deviceId":"<Gerät>","path":"/projekt/src","extensions":["ts"],"query":"runReadBundle","focus":["const deadline"],"limit":1}
```

Für eine Karte in einer Markdown-Datei eignet sich der genaue Titel als Suchbegriff.

```json
{"deviceId":"<Gerät>","path":"/projekt","extensions":["md"],"query":"Ticket 420","focus":["Team:","Status:"]}
```

- Bei `search_file_contents` ist `query` der Bezugspunkt. Mit `focus` gilt eine Zeile mit höchstens 96 Zeichen.
- `read_multiple_files` arbeitet mit bis zu 20 bekannten Pfaden. `search_files` liest bei gesetztem `focus` bis zu 20 passende Dateien. Bei beiden dient der erste Fokusbegriff als Bezugspunkt, beispielsweise `["Ticket 420","Team:","Status:"]`.
- Mit `features.bundleFocus` gelten dieselben Regeln für die einzelne Suche in `read_bundle`. Die Grössengrenzen pro Teilaufgabe bleiben bestehen.

`focus` akzeptiert 1–8 wörtliche Begriffe mit je bis zu 64 Zeichen. Die Suche ignoriert
Gross- und Kleinschreibung. Ein Ausschnitt enthält höchstens 1’024 Zeichen. Die
Zeilennummern in `lines` beginnen bei 1. Für `read_file` ist der entsprechende
`offset` um eins kleiner. Bei Dokumentparsern beziehen sich die Zeilen auf den extrahierten Text.

| Feld | Bedeutung |
| --- | --- |
| `scope: section` | Exakter Markdown-Titel mit einem bis sechs Rauten. Die nächste Überschrift beendet den Abschnitt. Für Feldnamen mit Doppelpunkt werden Wiederholungen geprüft. |
| `scope: definition` | JS-/TS-Funktion, Methode oder zugewiesene Funktion. Der TypeScript-Parser arbeitet nur mit der einzelnen Datei und wird beim ersten geeigneten Aufruf geladen. Die Grenze liegt bei 524’288 UTF-16-Einheiten je Datei. |
| `scope: literal` | Wörtliche Fundstellen, etwa bei Python, Go, Rust und CSS. Die Zugehörigkeit zu einem Datensatz oder Symbol ist offen. |
| `state: ok` | Die angeforderten Ausschnitte sind im angegebenen Bereich vorhanden. |
| `state: missing` | `missing` nennt fehlende Begriffe oder die fehlende Definition. Ein Aufruf kann auf eine andere Datei verweisen. |
| `state: ambiguous` | Mehrere Kandidaten oder Felder. `lines` nennt bis zu acht Fundstellen zur Prüfung. Es wird kein Wert ausgewählt. |
| `state: incomplete` | Beispielsweise unklarer Text, Parsergrenze oder gekürzte Zeile. Prüfe `truncated` und lies bei Bedarf gezielt nach. |

Bei einer fokussierten Suche nach einem einzelnen Bezeichner ausschliesslich in JS-/TS-Dateien
ordnet der Agent die ersten bis zu 32 passenden Dateien mit insgesamt höchstens
2’097’152 UTF-16-Einheiten vor der Seitenauswahl. Passende Definitionen kommen zuerst.
`rankedPrefix` zeigt an, wenn nur ein Teil sortiert wurde. `multipleDefinitions` warnt
bei mehreren erkannten Definitionen in verschiedenen Dateien dieses Teils. Für die
eindeutige Zuordnung über mehrere Dateien hinweg müssen die passenden Pfade geprüft werden.
Das Verfahren führt keinen Quelltext aus und löst keine Importe auf.

Bei der fokussierten Inhaltssuche auf Linux merkt sich der Agent bis zu 4’096 negative
Texttreffer als Prüfsummen im RAM. Einträge werden höchstens 30 Sekunden verwendet.
Schlüssel berücksichtigen Gerät, Nutzer, soweit vorhanden Sitzung, Freigaben,
Suchtext, Pfad und Dateimetadaten. Die Dateiliste wird neu ermittelt. Treffer werden
erneut gelesen. Ohne vertrauenswürdige Nutzerzuordnung, für sensible Pfade und für
Office-, PDF- oder OCR-Ergebnisse wird der Cache nicht verwendet. Bei einer Trennung
wird er geleert. Es gibt keinen vorab laufenden Indexer. Für eine Kontrollsuche bei ungenauen
Zeitstempeln die optionale adaptive Suche deaktivieren und `focus` weglassen.

### Tests im Quellprojekt

Verwende den öffentlichen Quellstand zur installierten Paketversion. Führe die Tests mit Node.js 22 im Verzeichnis `device-agent` aus.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
```

Die Tests verwenden temporäre Dateien und lokale Prozesse. Einige Tests benötigen lokale Netzwerkverbindungen. Für den Vergleich mit dem veröffentlichten Paket findest du die Anleitung im Stammverzeichnis des jeweiligen GitHub-Quellstands.
