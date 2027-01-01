import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTool, isSecretPath } from "../src/tools.js";
import { escalatesPrivileges, namesOutsidePath, namesSecretFile } from "../src/guard.js";

test("security audit: secret path patterns cover dev vars", () => {
  assert.equal(isSecretPath("/x/.dev.vars"), true);
  assert.equal(isSecretPath("/x/.dev.vars.local"), true);
  assert.equal(isSecretPath("/x/.envrc"), true);
  assert.equal(isSecretPath("/x/.env"), true);
  assert.equal(isSecretPath("/x/readme.md"), false);
});

test("secret names: the same answer with a folder in front, on POSIX and Windows", () => {
  const secret = [
    // .env at the start of the name or as a whole part of it.
    ".env", ".env.local", ".env.production", ".env.example.bak", ".env-prod", ".env_backup", ".env~",
    "prod.env", "staging.env", "docker.env", "process.env", "prod.env.local",
    // Conventional credential files and key formats.
    ".envrc", ".npmrc", ".netrc", ".pgpass", ".htpasswd", ".dev.vars", ".dev.vars.local", ".git-credentials", ".vault-token",
    "id_rsa", "id_ed25519.pub", "credentials", "credentials.json", "credentials.js", "secrets", "secrets.json", "secrets.py", "secret.txt",
    "server.pem", "server.key", "cert.p12", "store.pfx", "app.keystore", "release.jks", "key.ppk", "vault.kdbx", "AuthKey_ABC.p8",
    // A secret word as a whole word, also at the start of the name and in the plural.
    "password", "password.txt", "passwords.csv", "Passwords.md", "db-password.txt", "my_password.txt", "passwd.bak", "db_passwd",
    "token", "token.json", "access-token.txt", "refresh_token.json", "api_key.json", "api-key.txt", "apikey", "api_keys.json",
    "private-key.txt", "private_key", "my-secrets.json", "app-secrets.yaml", "client_secret_123.json", "aws-credentials.json",
    // A source file whose name ends in "secret" marks values, not code about them.
    "config.secret.ts", "app.secrets.js", "client_secret.py", "my-secret.ts",
  ];
  const open = [
    "readme.md", "package.json", "notes.txt", "environment.ts", "env.ts", "my.environment", "config",
    // Templates carry no values.
    ".env.example", ".env.sample", ".env.template", ".env-example", ".env_sample", "example.env", "sample.env", "prod.env.example",
    // Other words that merely contain a secret word, and design tokens.
    "tokenizer.json", "tokenize.py", "tokens.json", "design-tokens.json", "smbpasswd", "slides.txt",
    // Source code about secrets is not a secret. The exact names in the list above stay hidden.
    "secret-manager.go", "secret-storage.ts",
    "password.ts", "password.py", "token.ts", "auth.token.ts", "api-key.service.ts", "private-key.ts", "reset-password.tsx",
    "forgot-password.vue", "change-password.html", "password-reset.sql", "add_api_key.sql", "secret-storage.test.ts",
    "user-credentials.ts", "app.env.ts",
    // The account list holds no passwords.
    "passwd",
  ];
  for (const [names, expected] of [[secret, true], [open, false]] as const) {
    for (const name of names) {
      for (const path of [name, "/home/kim/project/" + name, "C:\\Users\\Kim\\project\\" + name])
        assert.equal(isSecretPath(path), expected, path);
    }
  }
  // Key and cloud folders hide everything below them.
  for (const path of ["/home/kim/.ssh/config", "/home/kim/.aws/credentials", "/home/kim/.kube/config", "C:\\Users\\Kim\\.ssh\\known_hosts"])
    assert.equal(isSecretPath(path), true, path);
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

test("command screening: paths outside the granted folders, on POSIX and in cmd.exe", async () => {
  const posix = (command: string) => namesOutsidePath(command, ["/home/kim/project"], "linux");
  for (const command of [
    "ls -la", "cat /home/kim/project/a.txt", "/usr/bin/git status", "grep x /home/kim/project/b 2>/dev/null",
    "git log main..feature", "echo ...",
  ]) assert.equal(posix(command), false, command);
  for (const command of [
    "cat /etc/hosts", "ls /home/kim", "cat /home/kim/projectx/a", "cd ..", "cd ../other", "cd .. && ls", "ls ..;pwd", 'cat "../x"',
  ]) assert.equal(posix(command), true, command);

  const env = { SystemRoot: "C:\\Windows", ProgramFiles: "C:\\Program Files" };
  const windows = (command: string) => namesOutsidePath(command, ["C:\\Users\\Kim\\project"], "win32", env);
  for (const command of [
    // A single /word is a switch, not a path.
    "dir /b", "dir /s /b *.txt", "findstr /s /i needle *.md", "type notes.txt", "echo done > NUL", "git log main..feature",
    'findstr /r "\\.txt$" list.txt', "curl https://example.com/a/b", 'node -e "console.log(1/2)"',
    // Inside the granted folder, in any spelling, and program folders.
    "type C:\\Users\\Kim\\project\\a.txt", "type c:/users/kim/PROJECT/sub/a.txt",
    '"C:\\Program Files\\Git\\bin\\git.exe" status', "C:\\Windows\\System32\\where.exe node",
  ]) assert.equal(windows(command), false, command);
  for (const command of [
    "type C:\\Users\\Other\\notes.txt", "type C:\\Users\\Kim\\projectx\\a.txt", "dir C:\\", "dir D:",
    'type "C:\\Users\\Other Folder\\a.txt"', "copy a.txt C:\\Temp\\a.txt", "set OUT=C:\\Temp\\x",
    "type \\\\server\\share\\a.txt", "type \\Windows\\win.ini", "type /Windows/win.ini",
    "cd ..", "cd ..\\other", "type ..\\x.txt",
  ]) assert.equal(windows(command), true, command);

  // The Windows forms of the other two checks.
  for (const command of ["runas.exe /user:Administrator cmd", "C:\\Windows\\System32\\runas.exe /user:admin cmd", "gsudo choco install x", "sudo.exe id"])
    assert.equal(escalatesPrivileges(command), true, command);
  for (const command of ["where sudo", "findstr /s sudo *.md", "dir sudo*"]) assert.equal(escalatesPrivileges(command), false, command);
  for (const command of ["type %USERPROFILE%\\.ssh\\config", "dir .aws\\"]) assert.equal(namesSecretFile(command), true, command);

  const root = await mkdtemp(join(tmpdir(), "lb-sec-"));
  const ctx = { deviceId: "dev1", name: "PC", permissionMode: "folder-bypass" as const, scopes: ["read", "write", "shell"] };
  await assert.rejects(runTool("execute_command", { command: "cd .. && ls", cwd: root }, [root], ctx), /system path/);
  await assert.rejects(runTool("execute_command", { command: "cat /etc/hostname", cwd: root }, [root], ctx), /system path/);
});
