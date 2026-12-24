#!/usr/bin/env bash
# Checks the `server` gate in .github/workflows/ci.yml (#422). The ruleset on `main` requires a check named `server`,
# and the server checks run side by side in `server-*` jobs, so the `server` job must be red, not skipped, whenever a
# part failed, was cancelled or was skipped. Checks that it needs every `server-*` job, runs even when one of them
# failed, that nothing may fail without failing its job, that no step in them has a condition that could skip it, that
# every server check is in a part, and runs the gate's own shell script on each kind of result. Also checks the
# check by feeding it broken copies, which must fail.
# Needs only bash. It runs in the `lint` job, outside the gate it checks.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ci="$here/../../.github/workflows/ci.yml"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

# The server checks, each of which must be a step of some `server-*` job.
commands=(
	'npm run lint'
	'bash ../tools/test/server_test_check_test.sh'
	'bash ../tools/test/server_doc_check_test.sh'
	'npm run check:test-docs'
	'npm run test:coverage'
	'npm run test:maps'
	'bash ../tools/mutation/mutation_test.sh'
)

# Prints the lines of job <id> of a workflow file, CRs stripped.
job() { # job <id> <file>
	tr -d '\r' < "$2" | awk -v id="$1" '
		/^jobs:/ { jobs = 1; next }
		jobs && /^  [^ #]/ { on = ($0 == "  " id ":") }
		on && !/^ *#/ { print }'
}

# Prints the gate's shell script: the block under `run: |` of the `server` job, without its indentation.
gate_script() { # gate_script <file>
	job server "$1" | awk '/^        run: \|$/ { on = 1; next } on && /^          / { print substr($0, 11); next } { on = 0 }'
}

# Returns 0 when the workflow's `server` gate is right; otherwise sets `why`.
check_gate() { # check_gate <file>
	local file="$1" server parts needs part command found script results
	why=""
	server="$(job server "$file")"
	[[ -n "$server" ]] || { why="no job 'server'"; return 1; }
	! grep -q '^    name:' <<< "$server" || { why="'server' has a name, which renames its check"; return 1; }
	grep -qx '    if: always()' <<< "$server" || { why="'server' lacks 'if: always()'"; return 1; }
	! tr -d '\r' < "$file" | grep -Eq '^ *(- )?continue-on-error:' || { why="something sets continue-on-error"; return 1; }
	parts="$(tr -d '\r' < "$file" | sed -n 's/^  \(server-[a-z0-9-]*\):$/\1/p' | sort)"
	[[ -n "$parts" ]] || { why="no 'server-*' job"; return 1; }
	needs="$(sed -n 's/^    needs: \[\(.*\)\]$/\1/p' <<< "$server" | tr -d ' ' | tr ',' '\n' | sort)"
	[[ "$needs" == "$parts" ]] || { why="'server' needs [${needs//$'\n'/ }], the parts are [${parts//$'\n'/ }]"; return 1; }
	# GitHub reports a job with a skipped step as success. A job-level `if:` is fine: the gate refuses `skipped`.
	for part in server $parts; do
		! job "$part" "$file" | grep -Eq '^ {8}if:|^ {6}- if:' || { why="a step of '$part' has a condition"; return 1; }
	done
	for command in "${commands[@]}"; do
		found=0
		for part in $parts; do
			job "$part" "$file" | grep -Fxq -e "      - run: $command" -e "        run: $command" && found=1
		done
		((found)) || { why="no server part runs '$command'"; return 1; }
	done
	grep -qx "          RESULTS: \${{ join(needs\.\*\.result, ' ') }}" <<< "$server" ||
		{ why="'server' does not read every needed result"; return 1; }
	script="$(gate_script "$file")"
	[[ -n "$script" ]] || { why="'server' has no script"; return 1; }
	# GitHub runs a `run:` script with `bash -e`.
	RESULTS='success success success success' bash -e -c "$script" > /dev/null ||
		{ why="the gate fails when every part passed"; return 1; }
	for results in '' failure cancelled skipped 'failure success success success' 'success cancelled success success' \
		'success success skipped success' 'success success success failure'; do
		! RESULTS="$results" bash -e -c "$script" > /dev/null || { why="the gate passes on results '$results'"; return 1; }
	done
	return 0
}

expect() { # expect <description> <pass|fail> <file> [text of the failure]
	local got
	if check_gate "$3"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$why" == *"${4:-}"* ]]; then echo "ok: $1"; else echo "FAIL: $1 (expected $2, got $got) $why"; fail=1; fi
}

# broken <description> <sed script> <text of the failure>: the script must change the file and fail the check.
broken() {
	tr -d '\r' < "$ci" > "$tmp/ci.yml"
	sed "$2" "$tmp/ci.yml" > "$tmp/broken.yml"
	cmp -s "$tmp/ci.yml" "$tmp/broken.yml" && { echo "FAIL: fixture: '$1' changes nothing"; fail=1; }
	expect "$1" fail "$tmp/broken.yml" "$3"
}

expect "the real workflow" pass "$ci"
broken "the gate is skipped when a part fails" '/^    if: always()$/d' "lacks 'if: always()'"
broken "a part is not needed" 's/^    needs: \[server-checks, /    needs: [/' "'server' needs"
broken "a new part is left out of the gate" 's/^  server:$/  server-new:\n    runs-on: ubuntu-latest\n&/' "'server' needs"
broken "the gate is renamed" 's/^  server:$/&\n    name: server gate/' "renames its check"
broken "a part may fail" 's/^  server-maps:$/&\n    continue-on-error: true/' "continue-on-error"
broken "a step may fail" 's/^      - run: npm run test:maps$/&\n        continue-on-error: true/' "continue-on-error"
broken "a step of a part is skipped" 's/^      - run: npm run test:maps$/&\n        if: false/' "a step of 'server-maps'"
broken "a named step of a part is skipped" 's/^      - name: Self-test the mutation runner$/&\n        if: github.event_name == '\''push'\''/' \
	"a step of 'server-mutation'"
broken "a part's step starts with a condition" 's/^      - run: npm run test:maps$/      - if: false\n        run: npm run test:maps/' \
	"a step of 'server-maps'"
broken "the gate's step is skipped" 's/^      - name: Every server part passed$/&\n        if: false/' "a step of 'server' has"
broken "the gate's step starts with a condition" 's/^      - name: Every server part passed$/      - if: false\n        name: Every server part passed/' \
	"a step of 'server' has"
broken "a server check is gone" '/^      - run: npm run check:test-docs$/d' "npm run check:test-docs"
broken "the coverage floor is not run" 's/npm run test:coverage$/npm test/' "npm run test:coverage"
broken "the gate reads other results" "s/join(needs\.\*\.result, ' ')/needs.server-maps.result/" "every needed result"
broken "the gate accepts anything" 's/|| exit 1$/|| true/' "the gate passes on results ''"
broken "the gate only refuses a failure" 's/\[\[ "$result" == success \]\]/[[ "$result" != failure ]]/' "results 'cancelled'"

exit $fail
