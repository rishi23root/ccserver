# Setting up ccserver

Ordered steps, for a person or a coding agent, from clone to working spend panels. Do each step's check before you go on.

The output of `ccusage` and of the `/api/*` endpoints is the machine owner's private usage data. Do not paste it into issues, pull requests or shared logs. The checks below print only a status where they can.

## 1. Clone

```bash
git clone https://github.com/rishi23root/ccserver.git
cd ccserver
```

Check: `test -f server/app.py && echo ok` prints `ok`.

## 2. Python 3.10 or newer

Install it from your distribution if it is missing.

Check:

```bash
python3 -c 'import sys; print("ok" if sys.version_info >= (3, 10) else "too old")'
```

## 3. Install `ccusage`

The spend panels need it. It needs Node.js and npm (https://nodejs.org/). This is a global npm install: ask the machine owner first.

```bash
npm install -g ccusage
```

Check: `ccusage --version` prints a version. If the command is not found, add the `bin` directory under `npm prefix -g` to `PATH`. If npm reports a permission error, use a user-owned npm prefix or a Node version manager rather than `sudo`.

## 4. `ccusage` can report

```bash
ccusage daily --json --by-agent | python3 -c 'import json,sys; json.load(sys.stdin)["daily"]; print("ok")'
```

Check: it prints `ok`. A traceback means `ccusage` failed or is too old for `--by-agent`; run `ccusage daily --json --by-agent` by itself to read the error, or update with `npm install -g ccusage@latest`.

## 5. Install the service

```bash
./scripts/install.sh
```

This writes `~/.config/systemd/user/ccserver.service`, replacing one that is there, then enables and restarts it. For another port, run `CCSERVER_PORT=<port> ./scripts/install.sh` and use that port below. `./scripts/install.sh --with-ccusage` does step 3 for you when `ccusage` is missing.

Check: `systemctl --user is-active ccserver.service` prints `active`. If not, read `journalctl --user -u ccserver.service -n 50`.

No `systemd`? Run `python3 -m server.app` in its own terminal instead, then continue.

## 6. The server answers

```bash
curl -s http://127.0.0.1:2300/api/health
```

Check: it prints `{"ok":true,"service":"ccserver","port":2300}`. Right after a restart, wait a second and try again.

## 7. Spend data arrives

```bash
curl -s 'http://127.0.0.1:2300/api/ccusage?refresh=1' | python3 -c 'import json,sys; r=json.load(sys.stdin); print("ok" if r["ok"] and not r.get("warning") else r.get("error") or r.get("warning"))'
```

Check: it prints `ok`. The first run can take most of a minute. Otherwise it prints the reason:

- `ccusage binary not found on PATH`: the service cannot see it. Pass the step 3 check, then run `./scripts/install.sh` again, which rewrites the service `PATH`.
- `(retrying in Ns)`: the server is backing off after a failure. Wait that long and repeat.

## 8. Other panels

Pull requests, provider limits and orchestration each need their own tool. See [External tools](README.md#external-tools) in the README.
