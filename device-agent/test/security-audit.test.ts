import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, isSecretPath } from "../src/tools.js";
import { escalatesPrivileges, namesSecretFile } from "../src/guard.js";

test("security audit: secret path patterns cover dev vars", () => {
  assert.equal(isSecretPath("/x/.dev.vars"), true);
  assert.equal(isSecretPath("/x/.dev.vars.local"), true);
  assert.equal(isSecretPath("/x/.envrc"), true);
  assert.equal(isSecretPath("/x/.env"), true);
  assert.equal(isSecretPath("/x/readme.md"), false);
});

test("security audit: privilege escalation via absolute path blocked", async () => {
  const root = await mkdtemp(join(tmpdir(), "lb-sec-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  await assert.rejects(runTool("execute_command", { command: "/usr/bin/sudo id", cwd: root }, [root], ctx), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "env sudo id", cwd: root }, [root], ctx), /privilege/);
  await assert.rejects(runTool("execute_command", { command: "cat .dev.vars", cwd: root }, [root], ctx), /secret/);
});

test("command screening: code and tool arguments are not mistaken for secret files", async () => {
  for (const command of [
    'grep -rn "process.env" src/', 'node -e "console.log(process.env.HOME)"', 'rg "import.meta.env" web/',
    "deno eval \"console.log(Deno.env.get('HOME'))\"", "ls src/environments",
    "python manage.py runserver --settings=app.environment", "git log --oneline -- config/app.environment.ts",
    "python3 -c \"import os; print(os.environ['HOME'])\"", 'grep -rn "msg.envelope" src/',
    "jq .key package.json", "jq '.key' data.json", "sort -t. -k2 file.txt",
    "cat .env.example", "cat .env.sample", "cp .env.template notes.txt",
  ]) assert.equal(namesSecretFile(command), false, command);
  for (const command of [
    "cat .env", "cat ./.env", "cat .env.local", "cat prod.env", "cat my_process.env", "cat .env_backup", "cat .env-prod",
    "source .env && node app.js", "docker run --env-file=.env img", "cat .envrc", "cat .dev.vars", "cat .dev.vars.local",
    "cat ~/.ssh/config", "ls .aws/", "cat ~/.gnupg/pubring.kbx", "cat id_rsa", "cat ~/.ssh/id_ed25519.pub",
    "cat .npmrc", "cat ~/.netrc", "openssl x509 -in cert.pem -noout -dates", "cat server.key", "cat *.pem", "cat certs/*.key",
    "type C:\\proj\\.env", '{"path":"/home/u/.env"}', '{"command":"cat .env"}',
    // A path in front makes it a file again, whatever the name.
    "cat ./process.env", "cat config/process.env", "type C:\\proj\\process.env", "cat ./.key", "cat certs/.pem",
  ]) assert.equal(namesSecretFile(command), true, command);
  // Known limit of a text comparison: these names without a path read as code.
  for (const command of ["cat process.env", "cat .key"]) assert.equal(namesSecretFile(command), false, command);

  const root = await mkdtemp(join(tmpdir(), "lb-sec-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  const done = await runTool("execute_command", { command: "echo process.env.HOME", cwd: root, waitMs: 5000 }, [root], ctx) as { status: string; stdout: string };
  assert.equal(done.status, "done");
  assert.equal(done.stdout.trim(), "process.env.HOME");
  await assert.rejects(runTool("execute_command", { command: "cat prod.env", cwd: root }, [root], ctx), /secret/);
});

test("command screening: asking about sudo is allowed, running it stays blocked", async () => {
  for (const command of [
    "echo sudo", "which sudo", "type sudo", "grep -rn sudo docs/", 'grep -rn "sudo" scripts/ | head -20',
    "grep sudo /etc/group | cut -d: -f4", "rg -n sudo README.md", "printf '%s\\n' sudo", "ls /usr/bin/sudo",
    "LC_ALL=C grep -c sudo notes.txt", "cat docs/sudo", "ls -la",
    // Discarding output or joining the streams writes nothing.
    "which sudo >/dev/null && echo yes", "which sudo &>/dev/null", "grep -rn sudo /etc 2>/dev/null | head -5",
    "grep -c sudo notes.txt 2>&1 | tail -1", "echo sudo >&2",
  ]) assert.equal(escalatesPrivileges(command), false, command);
  for (const command of [
    "sudo id", "/usr/bin/sudo id", "env sudo id", "FOO=1 sudo id", "doas id", "pkexec bash", "runas /user:admin cmd",
    "echo ok && sudo id", "echo sudo; sudo id", 'echo "sudo id" | sh', "echo sudo id | bash",
    "printf 'sudo id' > run.sh; sh run.sh", "echo $(sudo id)", "echo `sudo id`", "(sudo id)",
    "find . -name x -exec sudo rm {} \\;", "xargs sudo rm < list", "grep sudo x | xargs sudo", "rg --pre sudo pattern",
    "rg --hostname-bin sudo pattern",
    "apt list --installed | grep sudo", "man sudo", 'git commit -m "remove sudo usage"', 'bash -c "sudo id"',
    "nohup sudo id &", "time sudo id", "watch sudo id", "echo sudo\nsudo id",
    // Writing the word to a file prepares a script, also through a tool with an output argument.
    "echo sudo id > run.sh", "printf 'sudo id\\n' >> ~/.bashrc", "echo sudo id >/dev/null.sh", "echo sudo id >&run.sh",
    "echo sudo id >&1x", "echo sudo id | uniq - run.sh", "echo sudo id | tee run.sh",
  ]) assert.equal(escalatesPrivileges(command), true, command);

  const root = await mkdtemp(join(tmpdir(), "lb-sec-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  const done = await runTool("execute_command", { command: "echo sudo", cwd: root, waitMs: 5000 }, [root], ctx) as { status: string; stdout: string };
  assert.equal(done.status, "done");
  assert.equal(done.stdout.trim(), "sudo");
  await assert.rejects(runTool("execute_command", { command: 'echo "sudo id" | sh', cwd: root }, [root], ctx), /privilege/);
});
