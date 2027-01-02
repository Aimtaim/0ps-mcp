# 0ps · Review what runs on your device

**English** · [Deutsch](SECURITY.de.md)

This guide covers the 0ps device agent (`@0ps/mcp@0.4.75`). The [package comparison](README.md) shows whether the published files match your local build. To understand what the agent can access, you also need to review your device settings.

## Before you grant access

1. Create an empty test folder and put one sample file with no sensitive data in it. Keep keys, confidential documents and configuration files outside the folder.
2. Choose **Read only** (`read-only`). When pairing, check the folder, device, account and requested permissions. Keep the pairing code private.
3. Ask the connected chat to read only the sample file. Check the activity shown in your terminal. When you finish testing, disconnect the agent and revoke any permissions you no longer need in your account.

## From request to response

- **Connection.** The agent opens an outbound connection to the configured gateway. It uses TLS at the default address. When signing in to the gateway, the agent sends a device ID, device token, version and permission mode, among other details. [Connection setup](device-agent/src/ws.ts) · [Sign-in and responses](device-agent/src/agent.ts)
- **Access.** Gateway permissions, local rules and the type of tool determine which actions the agent can perform. For standard file operations, the agent checks the resolved paths and handles certain sensitive filenames separately. A filename alone tells you little about the contents. [Path checks](device-agent/src/guard.ts) · [Tools](device-agent/src/tools.ts)
- **Data transfer.** Responses travel through the gateway to the requesting client. When the agent reads a file, its contents can therefore appear in the AI chat. Optional history encryption is a separate process. The recipient may retain data already sent even after you revoke access. [History data](device-agent/src/verlauf-crypto.ts)
- **Local browser views.** The project management and support views can temporarily start a local HTTP server on `127.0.0.1`. Keep the links that open these views private. [Projects](device-agent/src/project-browser.ts) · [Support](device-agent/src/support-browser.ts)

## What does each mode allow?

| Mode for your own device | What the agent can do with the required permissions |
| --- | --- |
| `read-only` | The agent can read files. It blocks writes and shell commands. |
| `ask` | The agent asks before making changes or running commands. It can read files without asking each time. |
| `custom` | You set separate rules for reading, writing and shell access. |
| `folder-bypass` | Permitted actions can run without individual confirmation. File tools still check folder boundaries. |
| `system-bypass` | Additional system permissions can allow access outside the approved folders. Certain sensitive files require a separate permission. |

**The device checks each request itself.** The gateway sends the permissions and the mode it has stored for the device with every request. The agent checks that these permissions cover what the request is for: reading, changing or a command. If a request names a different mode from the one the device is running in, the stricter of the two applies. Access outside the approved folders requires `system-bypass` both on the device and in the request.

**Use shell access with care.** An approved command starts processes with the permissions of your local user account. Checks on the working directory and command input provide no operating system isolation. If you only need to read files, leave shell access disabled. Some requests can also start local utilities such as Git, PDF tools or optical character recognition (OCR) software.

[Permission rules](device-agent/src/permissions.ts) · [Command execution](device-agent/src/command-tree.ts) · [Process monitoring](device-agent/src/command-watchdog.ts) · [Documents](device-agent/src/documents.ts)

## Local changes and updates

A saved profile may contain sign-in credentials. Keep it private. Automatic startup, the local command-line interface, optional terminal fonts and automatic updates each have their own settings. A background service you previously set up can keep running when you close another terminal window.

The [update checks](device-agent/src/update-release.ts) include verifying the version number, npm signature and package contents. See [managed-updates.ts](device-agent/src/managed-updates.ts) for how the agent replaces the local copy. After an update, review the source code for the new version.

<a name="kontakt"></a>

## Contact

Please send your initial security report privately to [support@0ps.ch](mailto:support@0ps.ch). Include the agent version, operating system, what you expected to happen and what you observed. Use anonymized examples. Do not send full profiles, credentials, codes or complete logs.
