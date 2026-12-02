#!/usr/bin/env bats
# install.sh's --auto-approve and --no-auto-approve marker.

setup() {
	INSTALL="$BATS_TEST_DIRNAME/../../install.sh"
	STUBS="$BATS_TEST_TMPDIR/stubs"
	LOG="$BATS_TEST_TMPDIR/log"
	mkdir -p "$STUBS"
	: >"$LOG"
	export LOG
	local cmd
	for cmd in pi sudo visudo systemctl systemd-run gitleaks; do
		printf '#!/usr/bin/env bash\necho "$(basename "$0") $*" >>"$LOG"\n' >"$STUBS/$cmd"
		chmod +x "$STUBS/$cmd"
	done
	# visudo -cqf FILE also keeps a copy of the rule it checked.
	printf '#!/usr/bin/env bash\necho "visudo $*" >>"$LOG"\n[[ $1 == -cqf ]] && cp -- "$2" "%s"\nexit 0\n' \
		"$BATS_TEST_TMPDIR/rule" >"$STUBS/visudo"
	# sudo cat prints the installed rule when RULE_TEXT is set.
	printf '#!/usr/bin/env bash\necho "sudo $*" >>"$LOG"\nif [[ $1 == cat ]]; then\n\t[[ -n ${RULE_TEXT-} ]] || exit 1\n\tprintf "%%s\\n" "$RULE_TEXT"\nfi\nexit 0\n' >"$STUBS/sudo"
}

run_install() {
	[ "$(id -u)" -ne 0 ] || skip "running as root"
	run env PATH="$STUBS:$PATH" "$INSTALL" "$@"
}

@test "--auto-approve installs the marker, keeps the installed timeout and warns when it is 0" {
	RULE_TEXT='Defaults!/usr/local/bin/pi-share timestamp_timeout=2, timestamp_type=ppid' run_install --auto-approve
	[ "$status" -eq 0 ]
	[[ $output == *"sudo remembers your password for pi-share for 120 seconds."* ]]
	[[ $output == *"Automatic approval is on while sudo remembers your password."* ]]
	grep -q '^sudo install -m 0644 -o root -g root -- /dev/null /usr/local/etc/pi-read/auto-approve$' "$LOG"
	grep -q ' timestamp_timeout=2, ' "$BATS_TEST_TMPDIR/rule"

	: >"$LOG"
	run_install --auto-approve
	[ "$status" -eq 0 ]
	[[ $output == *"Automatic approval has no effect until sudo remembers the password"* ]]
	grep -q ' timestamp_timeout=0, ' "$BATS_TEST_TMPDIR/rule"
}

@test "a plain install leaves an existing marker untouched" {
	run_install
	[ "$status" -eq 0 ]
	! grep -q 'auto-approve' "$LOG"
}

@test "--no-auto-approve removes the marker and reports the mode off" {
	run_install --no-auto-approve
	[ "$status" -eq 0 ]
	[[ $output == *"Automatic approval is off."* ]]
	grep -q '^sudo rm -f -- /usr/local/etc/pi-read/auto-approve$' "$LOG"
}

@test "--auto-approve and --no-auto-approve combined with --uninstall exit 2, running nothing" {
	local args
	for args in "--auto-approve --uninstall" "--uninstall --auto-approve" "--no-auto-approve --uninstall" "--uninstall --no-auto-approve"; do
		# shellcheck disable=SC2086 # split on purpose
		run_install $args
		[ "$status" -eq 2 ]
		[[ $output == *usage:* ]]
	done
	[ ! -s "$LOG" ]
}

@test "--uninstall removes the marker" {
	run_install --uninstall
	[ "$status" -eq 0 ]
	run cat "$LOG"
	[ "${lines[0]}" = "sudo rm -f -- /usr/local/bin/pi-share /etc/sudoers.d/pi-read /usr/local/etc/pi-read/auto-approve" ]
	[ "${#lines[@]}" -eq 1 ]
}
