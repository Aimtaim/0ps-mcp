# Check an npm release locally

Use the source checkout for the version you want to inspect. These checks run on Linux with Node.js 22.19.0, npm 11.6.0 and Python 3.10 or later. The initial dependency installation may need network access. Run the commands from the repository root.

~~~sh
npm ci --prefix device-agent --ignore-scripts --no-audit --no-fund
npm run build --prefix device-agent
python3 -m unittest test_verify
python3 -m unittest discover -s release
npm run release:check --prefix device-agent
~~~

The last command copies exactly 91 compiled modules, the manifest, the npm README and the license into an empty temporary directory. It checks for unexpected files, personal addresses, local user paths and common secret formats. It also rebuilds the source in a separate directory and compares all file contents and the pinned SHA-512 digest. Review the changes yourself as well. Pattern matching can miss sensitive data.

## What the local test proves

The test uses a temporary npm configuration, a dummy credential and a loopback HTTP server. It blocks other npm socket destinations and keeps requests in memory. Each dry run must send zero uploads. Each simulated publish must send exactly one request to the local server with the expected tag, version, metadata and archive.

Both directory forms must omit personal paths and author fields. A separate control passes the archive path and expects npm to expose that path in the local request. If the CLI changes this behaviour, review the test before proceeding. Do not upload a tarball by filename.

The real registry supplies the publisher identity. A local run cannot prove which address npm will display. The source manifest rejects a plain directory publish. npm options that skip lifecycle hooks and clients that publish an archive directly can bypass that convenience check. It is not a registry access control.

## Maintainer workflow

1. Review the version, source, compiled files, release manifest and archive checksum. Update the version references, the pinned digest in the verification script and the two README digests together. Keep tags for previous releases unchanged.
2. Run the commands above and the agent tests. Keep the public source checkout separate from the internal gateway. Compare archives from both builds byte for byte.
3. Run the read-only command below in a trusted checkout. The current account must be the sole owner and its verified email must match the project contact. An unavailable profile check stops the release. Older public listings can still show a previous contact.
4. Only an explicitly authorised maintainer should use the separate upload option documented by the command’s help. It requires the exact package and version, repeats the local checks, validates the account and uses the temporary directory. It checks the public metadata, tags, npm signature and download afterwards. Never retry an interrupted upload until the registry state is known.
5. npm can ask for a second factor before it accepts the upload. It only asks on a terminal, so start the upload there. The command then hands the terminal to npm for that one step. npm prints the address to confirm with its identifier hidden and offers to open a browser. Press ENTER: in place of the browser, `release/confirm.py` shows the address on the terminal. Open it and confirm. The checks afterwards stand in for the upload receipt. Started without a terminal, the command stops and nothing is uploaded.

~~~sh
python3 release/publisher.py
~~~

To recheck a published release while it is still the latest version, use the following read-only command. A later standalone check cannot reconstruct earlier values of other tags. The comparison against the original tags happens during the upload workflow.

~~~sh
python3 release/publisher.py --post
~~~

If the public metadata differs, stop the release process and investigate privately. Keep user details, credentials and raw diagnostic output out of public issues.
