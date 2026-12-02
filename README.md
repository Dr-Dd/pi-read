# pi-read

A [pi](https://github.com/earendil-works/pi) extension that lets the agent read specific root-only files for a limited time, without running it as root.

## Why

Coding agents sometimes need to read files that only root can read: system configuration, logs, service files. The usual options are poor:

- paste the files in by hand, which is tedious;
- run the agent as root, which gives it far too much;
- give the agent a sudo tool, which lets it run any command as root once you approve it;
- loosen file permissions, which affects every program you run and is easy to forget to undo.

pi-read sits in between. The agent asks for the files it needs; you see the request and approve it with your sudo password. The agent gets read-only copies, and they disappear on their own.

## How it works

1. **The agent asks.** It calls the `request_root_read` tool with the files it wants, how long it needs them, and why.
2. **You approve.** pi shows you the request (files, duration, reason), then sudo asks for your password (see [Password prompt](#password-prompt)). Typing it approves the request; cancelling refuses it. By default sudo asks for the password for every request. If you turn on the remembered password (`install.sh --password-timeout`), a request on pi's terminal within that time asks Yes or No instead. With automatic approval (`install.sh --auto-approve`), it asks nothing while sudo remembers the password.
3. **The files are copied and filtered.** A small root-owned script, `pi-share`, copies the files into `/run/pi-share/`, which lives in RAM, and runs [gitleaks](https://github.com/gitleaks/gitleaks) over the copies before anyone can read them: every secret gitleaks flags is replaced with `[REDACTED]` (its whole line when the secret cannot be located safely), so it never reaches the agent (see [Filtering](#filtering)). The copies stay owned by root: an ACL entry lets your user read them and nobody else, and you cannot change them or add files next to them. No real file is changed.
4. **The agent reads the copies.** The tool tells the agent where each copy is, and it reads them with its normal tools.
5. **The copies are deleted** when the time is up, or earlier if pi exits first. Both are enforced by a root systemd service that `pi-share` starts for each share, so they work even if pi crashes, and need no second password. `pi-share` asks that service when it is due and reports the real deadline, which is a little earlier than "now + duration", since the copying takes time. A reboot clears the copies too, because `/run` is emptied on every boot.

If the agent needs more files later, it asks again, and you approve again.

The copies are snapshots, not the live files. For a fresh copy, the agent asks again.

### Filtering

The copies are not raw snapshots: `pi-share` runs gitleaks over them and replaces every secret gitleaks
flags with `[REDACTED]` before the agent can read them: `password = p4ssw0rd` becomes
`password = [REDACTED]`. If gitleaks is missing, cannot be trusted, or
fails, nothing is shared and the agent is told why.

gitleaks runs with a config built into `pi-share`: gitleaks' default rules, which catch
token-shaped secrets (cloud and API keys with a known prefix, private keys, long random strings),
plus rules for credentials written in config files, which the default rules miss on purpose (their
generic rule wants a long, random-looking value). The first two rules and their filters come from
[detect-secrets](https://github.com/Yelp/detect-secrets) (Apache-2.0), translated for gitleaks;
the last two are pi-read's own:

- a value assigned to a secret-sounding key, with `=`, `:`, `:=` or `=>`, or written
  `secret "...";`: keys containing `password`, `passwd`, `pwd`, `secret`, `api_key`, `auth_key`,
  `private_key`, `client_key`, `db_pass` and the like (`db_password`, `PGPASSWORD`,
  `AWS_SECRET_ACCESS_KEY`), plus, added by pi-read, `passphrase`, and `pass` or `psk` alone or
  after a prefix (`DB_PASS`, `SMTP_PASS`). Quoted keys (JSON, YAML, PHP arrays) count. A quoted
  value is replaced up to its closing quote; an unquoted one up to the end of the line (or a
  quote), a trailing comment included;
- the password in a URL (`postgres://app:S3cret@db/app`), whole even when it holds a raw `:` or
  `@`;
- the value of `requirepass`, `masterauth` (Redis), `bindpw` and `rootpw` (OpenLDAP, nslcd);
- the text of an XML element such as `<password>` or `<secret>`, with or without attributes.

They skip `[REDACTED]` and `${VAR}`, and all but the XML rule skip `$VAR`. Values must be at least
4 characters (3 for a URL password). The key rule also skips, as detect-secrets does, values with
no letter (`********`, `12345678`), values that are calls or lookups (`get_secret()`,
`os.environ["X"]`), placeholders (`{{ ... }}`, `<...>`) and keys holding `_id`; and, added by
pi-read, yes/no-style values (`true`, `null`, also as JSON `null,`) and nsswitch lines
(`passwd: files systemd`). Not caught: a credential under another key name (`token = ...` is left
to gitleaks' default rules, which want a random-looking value), an all-digit password outside a
URL, a bare password on a line with no key, and a URL password holding a raw `/`.

The key rule also flags log lines where such a word is followed by `:` (`passwd: password updated
successfully`); in a log the same line usually recurs, so such a file is refused rather than
shared (see the redaction check below).

- gitleaks must be root-owned and not writable by group or other, and `pi-share` looks for it on its
own `PATH` (`/usr/local/bin`, then the system directories), never yours.
- The scan runs over the copies under a number, not under their real path: gitleaks' default
  configuration skips paths such as `node_modules/` or `package-lock.json`, and a copy keeping its
  path would never be scanned.
- gitleaks cannot rewrite files, so `pi-share` does the redaction from its report. Only lines gitleaks
  reports are touched, and the file keeps its line count. On a flagged line only the secret is
  replaced, every place it appears. When there is any doubt, the whole line is replaced instead: a
  secret spanning several lines (a private key), one gitleaks found by decoding (base64 and the
  like), or one that cannot be found on its line as reported.
- The redaction is checked before the copies are handed over: every secret gitleaks reported is
  searched for in its redacted copy, and gitleaks runs again over the redacted copies. If either
  check still finds something (a line number gitleaks got wrong, or the same secret elsewhere in the
  file), nothing is shared. So a password that also appears unflagged elsewhere in the same file
  (`user = postgres` and `password = postgres`, or `admin` next to `administrator`) makes the
  share fail rather than leave a copy of it.
- Nothing you control can steer the scan: the rules are the ones built into `pi-share`;
  `GITLEAKS_CONFIG`, a `gitleaks.toml` and a `.gitleaksignore` are ignored, and a `gitleaks:allow`
  comment inside a file does not opt that line out.

Detection is best effort. A secret no rule matches, one inside an archive, and one in a file gitleaks
could not read all reach the copy: see [What it protects against](#what-it-protects-against-and-what-it-doesnt).

### Directory listings

The agent can also ask for listings of root-only directories, with the `request_root_list` tool:
one level deep (the default) or recursively, up to 10 levels. You approve them the same way, and
the listings are files in the share, filtered through gitleaks and deleted with it. `pi-share`
checks each directory as it checks a file: written out in full (no links), not on the never-share
list, and not writable by you. A never-share directory mounted somewhere else is refused too.

A listing is `ls -l` style: mode, links, owner, group, size, modification time and the path
relative to the listed directory (`.` for itself), sorted by path, after a `#` header line.

- **Never-shared entries are left out.** An entry on the never-share list, a hard link to a
  never-share file, or a never-share directory mounted inside the listed one is left out, along
  with everything below it. A `#` line at the end says how many entries were left out, never which.
- **Links are never followed.** A link is shown as `name -> target`, and its target directory is
  not entered. A link whose target is never shared (as written, or after following the links on
  the way) shows `name -> [never shared]` instead, so a link cannot leak a never-share name.
- **Names cannot fake lines.** A name with a control character (a newline, an escape) is written
  quoted, as `$'...'`.
- **Large trees are cut short.** A listing stops after 5000 entries per directory, or after 30
  seconds, and says so in a `#` line at the end. Entries that root could not read are mentioned
  there too.

### Password prompt

Your password always goes to sudo itself, never to the agent or the conversation. pi-read uses the first of these that works:

1. **In pi.** In an interactive pi session (a terminal, tmux, SSH), pi steps aside and sudo asks on pi's own terminal, exactly as in a normal shell. pi comes back when sudo is done.
2. **A tmux popup.** When pi has no terminal to give up (for example a subagent) but runs inside tmux, sudo asks in a tmux popup.
3. **A graphical askpass.** Otherwise, in a graphical session, sudo asks through an askpass program such as `ksshaskpass`.
4. **Otherwise the request fails**, and the agent is told that no password prompt was available.

On pi's terminal and in the tmux popup, a spinner confirms the password was accepted while pi-share prepares the copies.

Subagents can request files too, through the tmux popup or the askpass. It works, but it is meant for exceptions: prefer letting the main agent ask.

**Remembered password.** Off by default: sudo asks for the password for every request. Turn it on
with `install.sh --password-timeout DURATION`; then, on pi's own terminal, sudo remembers the
password for `pi-share` for that time, and every approved request starts the time again. A request in that time shows the
request with a **Yes / No** question instead of the password prompt: nothing is selected at first,
left selects Yes, right selects No, enter confirms, and esc refuses. No refuses without running sudo.

**Automatic approval.** Also off by default. With `install.sh --auto-approve`, a request on
pi's terminal is approved without the Yes/No question while sudo remembers the password: the
request is still shown, then `sudo pi-share` runs with no prompt. When sudo no longer remembers
the password, it asks for it as usual, and the next request is automatic again. This applies to
both request tools. Turn it off with `install.sh --no-auto-approve`; a plain `install.sh` keeps
the setting. The mode is a root-owned marker at `/usr/local/etc/pi-read/auto-approve`, installed
by `install.sh`, so the agent running as you cannot switch it on. It does nothing while the
password timeout is `0`.

- The remembered password works only for `pi-share`, and only for the pi that it was typed in.
  Other sudo commands, other pi sessions, subagents and commands the agent runs through its bash
  tool still ask (but see the `pi.exec()` caveat below), and
  a password you typed for another sudo command does not approve a request. The sudoers rule
  keeps it in its own directory (`timestampdir=/run/sudo/pi-read`) and ties it to the pi process
  (`timestamp_type=ppid`).
- The tmux popup and the graphical askpass always ask for the password: pi cannot ask Yes or No there.
- Automatic approval only removes the Yes/No question: it does not extend the password timeout,
  and it does nothing when sudo would ask for the password. It has the same `pi.exec()` caveat as
  the remembered password below.
- Set the time with `install.sh --password-timeout DURATION` (`45s`, `2m`, up to `1h`; `0`, the
  default, asks for the password every time). Later runs of install.sh without the option keep the
  time already installed; a first install asks every time.
- **Why it is off by default.** sudo ties the remembered password to the pi process and its
  session, not to the request pi shows you. The agent's bash tool runs commands in a session of
  their own, so they cannot reuse it; but a process pi starts in pi's own session, such as an
  extension tool that runs agent text through `pi.exec()`, can run `sudo -n pi-share` within the
  time and approve a request with no question. And before asking Yes or No, pi checks with
  `sudo -n pi-share --probe` whether sudo still remembers the password: that check starts the time
  again, even when you then answer No.
- **Why automatic approval is off by default.** The Yes/No question is what makes a process pi
  starts in pi's own session (such as an extension tool that runs agent text through `pi.exec()`)
  wait for you before it can approve a request. With automatic approval on, such a process can have
  requests approved with no question at all while sudo remembers the password. Turn it on only if
  you accept that; `install.sh --no-auto-approve` brings the question back.

### Limits

| Setting | Value |
| --- | --- |
| Longest share | 60 minutes (`1h`). Built into `pi-share`; nothing the agent asks for can raise it |
| Default share | 15 minutes (`15m`) |
| Password remembered | Off by default (`install.sh --password-timeout`, `0` to `1h`), on pi's terminal only |
| Automatic approval | Off by default (`install.sh --auto-approve`), on pi's terminal only, while sudo remembers the password |
| Size per share | 50 MB, since the copies use RAM |
| Listing depth | 10 levels (default 1) |
| Listing size | 5000 entries per directory, 30 seconds per directory |
| Reason | 200 characters, on one line, so it cannot push the file list off the approval screen |

Durations are written the way `sleep` takes them: `90` or `90s` for seconds, `15m` for minutes, `1h` for hours.

### Files that are never shared

Some files are effectively passwords. `pi-share` refuses them even if you approve them. By default these are:

- password hashes: `/etc/shadow`, `/etc/gshadow`, `/etc/security/opasswd` and their backups, including the copies in `/var/backups` (`/var/backups/*shadow*`)
- SSH host private keys: `/etc/ssh/ssh_host_*_key`
- TLS private keys: `/etc/ssl/private`, `/etc/letsencrypt/archive`, `/etc/letsencrypt/live`, `/etc/pki/tls/private`
- other service secrets: `/etc/krb5.keytab`, `/etc/ipsec.secrets`, `/etc/ppp/*-secrets`
- root's home folder: `/root`
- stored credentials and disk keys: `/etc/credstore`, `/etc/credstore.encrypted`, `/etc/cryptsetup-keys.d`, `/var/lib/systemd/credential.secret`, `/run/credentials`
- network secrets: `/etc/wireguard`, `/etc/NetworkManager/system-connections`, `/run/NetworkManager/system-connections`, `/etc/wpa_supplicant`, `/var/lib/iwd`, `/var/lib/bluetooth`
- the package signing keyring: `/etc/pacman.d/gnupg`
- directory service and virtualisation state: `/var/lib/samba/private`, `/var/lib/sss`, `/etc/libvirt/secrets`, `/var/lib/tailscale`, `/etc/kubernetes`, `/var/lib/kubelet`
- memory contents: `/var/lib/systemd/coredump` and `/swapfile`
- container storage: `/var/lib/docker`, `/var/lib/containers`

The list is a root-owned file, `/usr/local/etc/pi-read/never-share.list`, and you change it by editing that file as root:

```sh
sudoedit /usr/local/etc/pi-read/never-share.list
```

Changes apply from the next request; there is nothing to re-run. Each line is one absolute path, and it refuses that path and everything below it. `*`, `?` and `[...]` work as in the shell, except that `*` also crosses `/`. Blank lines and lines starting with `#` are ignored. `install.sh` creates the file from the shipped defaults in [`never-share.defaults`](never-share.defaults) when none is installed. Don't edit `never-share.defaults`: nothing reads it after that. The defaults grow over time, and an existing install keeps its own list, so after an update run `install.sh --reset-never-share` (this replaces your list, so reapply your own edits) or compare your list with the defaults. To compare your list with the defaults, or go back to them:

```sh
sudo diff -u ~/.pi/agent/git/github.com/Dr-Dd/pi-read/never-share.defaults /usr/local/etc/pi-read/never-share.list
~/.pi/agent/git/github.com/Dr-Dd/pi-read/install.sh --reset-never-share
```

`pi-share` refuses every request when the list is missing, has no entries, has an entry that is not an absolute path or holds a control character, is a link, is not owned by root, or is writable by you (directly or through a folder above it).

To catch hard links to never-share files, `pi-share` walks the list's entries: for a file request only when a requested file has more than one link or sits on a filesystem that is mounted more than once or bind-mounted (then a never-share file could be the same file under another name), and always for a listing. A walk that fails, or takes longer than 30 seconds for one entry, refuses the request. Files that disappear while it walks (common under `/var/lib/docker`) do not.

Whatever the list says, `pi-share` also refuses `/proc`, `/sys` and `/dev`, swap devices, anywhere you can write (such as your own home folder and `/tmp`), and links that lead to any of the above.

Links are refused altogether, as is any path that is not written out in full (`/etc/../etc/fstab`): you approve the path you are shown, so it has to be the file that gets copied. `pi-share` names the real path in its refusal, and the agent can ask for that instead.

Paths with control characters (a tab, a newline) are refused too: `pi-share` prints one file per line as `requested<TAB>copy`, so it could not pass such a path on.

## Installation

pi-read installs in two steps: pi installs the extension from git, then `install.sh` from pi's copy installs the system files.

```sh
pi install git:github.com/Dr-Dd/pi-read
~/.pi/agent/git/github.com/Dr-Dd/pi-read/install.sh
```

Or as one line (it honours `PI_CODING_AGENT_DIR` if you set it):

```sh
pi install git:github.com/Dr-Dd/pi-read && "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/github.com/Dr-Dd/pi-read/install.sh"
```

`pi install` clones the repository into pi's package folder; no clone of your own is needed. `install.sh` then asks for your sudo password and installs `pi-share`, its sudoers rule
and the [never-share list](#files-that-are-never-shared). Read it before you run it (it is in pi's
copy, at the path above): it changes system files. It never runs `pi` itself. It installs the
never-share list only when none is installed yet; your edits are never overwritten (it tells you when
your list differs from the shipped defaults).

Until `install.sh` has run, pi shows a warning when it starts (and after `/reload`) that names what is
missing and the full path of the `install.sh` to run. The warning only tells you; it never runs
`install.sh` or sudo.

### Updating

Update the extension with `pi update --extensions` (or `pi update git:github.com/Dr-Dd/pi-read`), then
run `~/.pi/agent/git/github.com/Dr-Dd/pi-read/install.sh` again. `pi-share` is a root-owned copy, so it stays
at the old version until `install.sh` runs again, and so does the sudoers rule (its password
timeout is kept). The extension notices the difference: pi warns you
when it starts or after `/reload`, naming the `install.sh` to run, and the extension refuses requests
until then, telling the agent to ask you for this.

### Uninstalling

Remove the system files first, then the extension (`pi remove` deletes the copy that holds
`install.sh`):

```sh
~/.pi/agent/git/github.com/Dr-Dd/pi-read/install.sh --uninstall
pi remove git:github.com/Dr-Dd/pi-read
```

`--uninstall` keeps your never-share list and removes the automatic-approval marker with the other
system files; `--uninstall --purge` removes the list too.

Requirements: Linux with systemd (its `/run` tmpfs needs ACL support, the default), sudo, `setfacl` (the `acl` package), [gitleaks](https://github.com/gitleaks/gitleaks) 8.21.3 or newer,
and pi. gitleaks has to be root-owned and not writable by your user (a distribution package is fine);
`install.sh` refuses to install without it, and `pi-share` refuses one it cannot trust. Optional: tmux
3.2 or newer for popups, an askpass program for graphical prompts.

pi-read runs sudo, tmux, `sh` and the askpass only from the system directories (`/usr/local/sbin`,
`/usr/local/bin`, `/usr/sbin`, `/usr/bin`, `/sbin`, `/bin`), never from your `PATH`, and only when they
are root-owned and not writable by group or others, like every folder and link on the way to them.
A `$SUDO_ASKPASS` that fails this rule is ignored, and the known askpass programs are looked for instead.

## Development

Requirements: Node.js 22.19 or newer, plus `shellcheck` and `shfmt` from your system's package manager. Everything else is pinned in `package-lock.json`:

```sh
npm ci
./check.sh   # typecheck, Biome, shellcheck, shfmt, node:test and bats tests
```

To try a local clone, load it with `pi -e .` (or install it with `pi install ./pi-read` in place of
the git source, not next to it), then run `./install.sh` from the clone.

## What it protects against, and what it doesn't

**It does stop:**

- the agent getting anything but read-only copies of the files you approved;
- the agent changing the copies, or writing files of its own into `/run` to fill it;
- the agent reading a secret gitleaks recognises: it is replaced with `[REDACTED]` (the whole line when it cannot be located safely);
- the agent reading the files on the never-share list, even if you approve them;
- other users on the machine reading the copies;
- shares lasting longer than you allowed, or than the hard limit;
- tricks such as a link in your home folder with a harmless name pointing at another file, or a program planted on your `PATH` to run as root;
- a fake sudo or askpass planted on your `PATH` (or set as `$SUDO_ASKPASS`) to capture your password.

**It does not stop:**

- **Other programs running as you.** While a share lasts, any program you run can read the copies, not only pi. The roadmap below fixes this.
- **A tampered pi.** pi and its extensions live in your home folder, so a program running as you could modify them. A tampered pi could show you one request and send another, or capture your password while sudo is asking on its terminal. Your sudo password unlocks everything, not only `pi-share`.
- **The agent copying what it reads** somewhere else, for example into your home folder.
- **Your model provider seeing the files.** Anything the agent reads goes into the conversation. This is why the never-share list exists. Only approve what you would be happy to send.
- **Secrets gitleaks does not recognise.** The filter is only as good as its rules (see
  [Filtering](#filtering)). A secret no rule matches (a password under a key name the rules do not
  know, or on a line with no key at all), one inside an archive, or one in a file gitleaks skipped
  (it warns instead of failing when it cannot read a file) still reaches the copy.
- **Secrets missing from the list.** The list blocks known secrets; you still approve every file.
- **Yes instead of a password, or no question at all.** If you turn on the remembered password,
  answering Yes is enough to approve a request while sudo remembers it: read it before you answer.
  With automatic approval on, no question is asked at all while sudo remembers it, and a process
  pi starts in pi's own session may approve one with no question (see
  [Remembered password](#password-prompt)). `install.sh --password-timeout 0`, the default, brings
  back the password for every request, and `install.sh --no-auto-approve` brings back the Yes/No
  question.

## Roadmap

### Only pi can read the shares

Today any program running as you can read a share while it lasts. The plan to limit shares to pi:

1. Create a group called `pi-read`. Your user is *not* a member, so your normal programs don't have it.
2. Start pi with that group added to its process only: `sudo -g pi-read pi`, behind a shell function so you can still type `pi`. The programs pi starts inherit the group. Starting pi asks for your password once.
3. Make the copies readable by the `pi-read` group instead of your user.

The kernel then enforces that only that pi session can read shares. Two limits remain:

- **pi can be tampered with.** pi and its extensions live in your home folder, so a program running as you could modify them and gain the group the next time you start pi. Running pi as a separate user, with its files owned by root, would close this.
- **No password-free launch.** Letting pi start with the group without a password would let any program running as you do the same, which defeats the purpose.

## License

[WTFPL](LICENSE): do what you want with it.

The gitleaks rules in `bin/pi-share` translated from
[detect-secrets](https://github.com/Yelp/detect-secrets) stay under its licence,
[Apache-2.0](LICENSES/Apache-2.0.txt) (and, for the part detect-secrets took from Bandit, the MIT
notice reproduced in `bin/pi-share`).
