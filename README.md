# 0ps · Local MCP agent

**English** · [Deutsch](README.de.md)

[![npm comparison on main](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml?query=branch%3Amain)

0ps lets you give an AI chat access to selected folders on your computer through the Model Context Protocol (MCP). Before connecting a device, you can inspect the agent, review its permissions and compare a local build with the package published on npm.

[Source code](device-agent/src/) · [Permissions and data flow](SECURITY.md) · [CLI guide](docs/CLI.md) · [@0ps/mcp 0.4.71 on npm](https://www.npmjs.com/package/@0ps/mcp/v/0.4.71) · [Apache-2.0](LICENSE)

<a name="0ps-im-terminal"></a>

## Terminal demo

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/media/0ps-terminal-en.png">
  <img src="docs/media/0ps-terminal-en.gif" width="100%" alt="The Studio profile shares Video and Private. After reviewing a change and saving it, only Video remains on the local list.">
</picture>

[**Getting started** · MP4 · 25 s](docs/media/0ps-getting-started.mp4?raw=true) · [**Stop sharing a folder** · MP4 · 41 s](docs/media/0ps-folder-access.mp4?raw=true)

The second video uses the optional `0ps` command. You can open the same menu with `npx @0ps/mcp folders`. To remove `Private` from the local list, stop the agent before saving. Choose `2` to remove a folder, then select `Private`. Press `5` to preview the change and `y` to save it. The change takes effect the next time the agent starts. Both folders and their files stay on disk.

The demos use version `0.4.68` and sample data. Run `npx @0ps/mcp folders list` to see the folders saved on this device. To check active permissions at the gateway, sign in and run `npx @0ps/mcp folders check`.

## What runs on my computer?

When you ask to read a file, the agent receives the request from the gateway. It checks the permissions and the file path, reads the file locally and returns the result to the requesting client through the gateway. In `ask` mode, the agent can perform an allowed read without another prompt. Shell commands require separate permission and run with the privileges of your local user account.

| Question | Where to look |
| --- | --- |
| How does my device connect? | [Sign-in](device-agent/src/login.ts) · [Pairing](device-agent/src/pairing.ts) · [Connection](device-agent/src/ws.ts) |
| How does the agent decide what to allow? | [Permissions](device-agent/src/permissions.ts) · [Folder boundaries](device-agent/src/guard.ts) · [Confirmation](device-agent/src/confirmation.ts) |
| Where does the agent run tasks and send results? | [Agent](device-agent/src/agent.ts) · [Tools](device-agent/src/tools.ts) · [Processes](device-agent/src/command-tree.ts) |
| What stays installed on my device? | [Local command](device-agent/src/local-command.ts) · [Startup service](device-agent/src/service.ts) · [Updates](device-agent/src/update-release.ts) |

<a name="stimmt-der-quellcode-mit-npm-überein"></a>

## Verify the npm package

Use a fresh checkout of the 0.4.71 source. To verify the version shown in the videos, use the [v0.4.68 source and verification script](https://github.com/Aimtaim/0ps-mcp/tree/v0.4.68).

We tested these steps with Node.js 22.19.0, npm 11.6.0 and Python 3. You can run the comparison without a 0ps account. Review [package.json](device-agent/package.json), [package-lock.json](device-agent/package-lock.json) and [verify.py](verify.py) first.

Run these commands from the repository root.

```sh
npm ci --prefix device-agent --ignore-scripts --no-audit --no-fund
npm pack --ignore-scripts --registry=https://registry.npmjs.org/ @0ps/mcp@0.4.71
python3 verify.py 0ps-mcp-0.4.71.tgz
```

On Windows, use `npm.cmd` and `py -3` if needed. The script checks the archive’s SHA-512 digest, compiles the source into an empty temporary directory and compares all 89 JavaScript files plus `package.json`, `README.md` and `LICENSE` byte for byte. It exits with an error if any file differs. The script does not start the agent.

You can independently check the expected digest in the `dist.integrity` field of the [npm metadata](https://registry.npmjs.org/@0ps%2Fmcp/0.4.71).

```text
sha512-8Cl4dSg0NEpqZJV7u6CTRMFyTFipgAhZZflrWC/c8rn+yuVxAQVXQVz2R4KHjZ+/NiQfDa6xd2VBUw+4fdxsOA==
```

A match covers the files shipped in this version of the npm package. Separately installed dependencies and the hosted gateway fall outside this check. Each new version needs its own comparison. A full security review also requires examining what the code does.

**Verifying 0.4.70?** The English and German READMEs at that tag display the previous version’s digest. The [verification script at v0.4.70](https://github.com/Aimtaim/0ps-mcp/blob/v0.4.70/verify.py) contains the correct value for that release.

## Run the tests

```sh
cd device-agent
npm run build
npm test
```

The tests create temporary files, start local processes and sometimes open local network connections. The original package manifest also lists `test:gateway`, which requires an internal server environment and runs separately.

The [GitHub workflow](.github/workflows/verify.yml) checks pushes to `main` and new stable version tags. The badge tracks `main`. For a particular release, look for its commit in the [workflow runs](https://github.com/Aimtaim/0ps-mcp/actions/workflows/verify.yml). For older tags, use the local comparison above.

The workflow has read-only access to the repository. It [scans the package](release/privacy.py) for common signs of personal email addresses, local paths and credentials. If a step fails, the public log identifies the step and hides test output and matches.

You can also [inspect the npm upload locally](release/README.md). This checks the package and outgoing metadata against a test registry on your computer. The public registry adds publisher details separately.

## What this release includes

The sources in `device-agent/src` include the embedded terminal graphics and font data. Test fixtures use fictional names. This repository excludes the gateway, web interface, cloud infrastructure and internal development tools.

**Why do some files still say LocalBridge?** LocalBridge was the original project name. The agent keeps that name in the older command alias, saved profiles, startup services and checks for existing installations. Both command names in the npm package run the same file.

[Report a security issue privately](SECURITY.md#contact) · [0ps setup guide](https://gateway.0ps.ch/anleitung)
