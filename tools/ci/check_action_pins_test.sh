#!/usr/bin/env bash
# Self-test for tools/ci/check_action_pins.sh (#209): builds small temp repositories and checks that pinned
# references pass and that each way of not pinning one (tag, branch, short SHA, missing version, quoted or
# oddly laid out YAML, local action, reusable workflow, docker image, unreadable file) fails with its reason.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
check="$here/check_action_pins.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

sha=0123456789abcdef0123456789abcdef01234567
digest=$sha${sha:0:24}
pinned="o/r@$sha # v1.2.3"
repo="$tmp/repo"
wf=.github/workflows/ci.yml

# fresh: an empty repository.
fresh() {
	rm -rf "$repo"
	git init -q "$repo"
}

# put <path> <text>: writes a file of the repository; \n in the text is a line break.
put() {
	mkdir -p "$repo/$(dirname "$1")"
	printf '%b\n' "$2" > "$repo/$1"
}

# steps <step lines>: the workflow, with the given lines as its steps.
steps() { put "$wf" "on: push\njobs:\n  a:\n    runs-on: x\n    steps:\n$1"; }

# expect <description> <pass|fail> [text of the output]
expect() {
	local out got
	if out="$(bash "$check" "$repo" 2>&1)"; then got=pass; else got=fail; fi
	if [[ "$got" == "$2" && "$out" == *"${3:-}"* ]]; then
		echo "ok: $1"
	else
		echo "FAIL: $1 (expected $2, got $got): $out"
		fail=1
	fi
}

# good <description> <step lines> and bad <description> <step lines> <text of the failure>
good() { fresh; steps "$2"; expect "$1" pass "everything pinned"; }
bad() { fresh; steps "$2"; expect "$1" fail "$3"; }

good "a commit SHA with its version" "      - uses: $pinned"
good "a sub-folder of an action, on a named step" "      - name: n\n        uses: o/r/sub/dir@$sha # v10.0.1"
good "CRLF line ends" "      - uses: $pinned\r"
good "a script that only mentions uses" "      - run: |\n          echo 'uses: o/r@v1'"
good "a docker image by digest" "      - uses: docker://alpine@sha256:$digest"

bad "a tag" "      - uses: actions/checkout@v5" "not pinned to a full"
bad "a tag with a version comment" "      - uses: o/r@v5 # v5.0.0" "not pinned to a full"
bad "a branch" "      - uses: o/r@main # v1.0.0" "not pinned to a full"
bad "a short SHA" "      - uses: o/r@${sha:0:7} # v1.0.0" "not pinned to a full"
bad "41 hex digits" "      - uses: o/r@${sha}a # v1.0.0" "not pinned to a full"
bad "no ref at all" "      - uses: o/r" "not pinned to a full"
bad "one unpinned step after a pinned one" "      - uses: $pinned\n      - uses: o/r@v2" "not pinned to a full"
bad "an expression" "      - uses: o/r@\${{ env.REF }}" "not pinned to a full"
bad "no version comment" "      - uses: o/r@$sha" "needs the version"
bad "a comment that is no version" "      - uses: o/r@$sha # main" "needs the version"
bad "a major version only" "      - uses: o/r@$sha # v5" "needs the version"
bad "a quoted value" "      - uses: \"$pinned\"" "one unquoted line"
bad "a quoted key" "      - \"uses\": o/r@v1" "one unquoted line"
bad "an escaped key" "      - \"\\\\x75ses\": o/r@v1" "one unquoted line"
bad "a key in capitals" "      - Uses: o/r@v1" "one unquoted line"
bad "a space before the colon" "      - uses : o/r@v1" "one unquoted line"
bad "flow style" "      - { uses: o/r@v1 }" "one unquoted line"
bad "the value on the next line" "      - uses:\n          o/r@v1" "one unquoted line"
bad "a block value" "      - uses: >-\n          o/r@v1" "one unquoted line"
bad "a value continued on a second line" "      - uses: o/r@$sha\n          x" "one unquoted line"
bad "a complex key" "      - ? uses\n        : o/r@v1" "one unquoted line"
bad "an anchored step" "      - &s\n        uses: o/r@v1\n      - *s" "not pinned to a full"
bad "an aliased value" "      - env: { R: &r o/r@v1 }\n        uses: *r" "one unquoted line"
bad "a repeated key" "      - uses: o/r@v1\n        uses: $pinned" "not pinned to a full"
bad "a docker image by tag" "      - uses: docker://alpine:3" "not pinned by @sha256"
bad "a docker image with a short digest" "      - uses: docker://alpine@sha256:$sha" "not pinned by @sha256"
bad "broken YAML" "      - uses: [" "cannot read it"

fresh
expect "no workflow at all" fail "no workflow"

fresh
put "$wf" "on: push\njobs:\n  a:\n    uses: o/r/.github/workflows/w.yml@v1"
expect "a reusable workflow by tag" fail "not pinned to a full"
put "$wf" "on: push\njobs:\n  a:\n    uses: o/r/.github/workflows/w.yml@$sha # v1.0.0"
expect "a reusable workflow by SHA" pass
put .github/workflows/two.yaml "jobs:\n  a:\n    uses: o/r@v1"
expect "a second workflow file, .yaml" fail "two.yaml:3"

fresh
steps "      - uses: ./tools/act"
expect "a local action that does not exist" fail "no action or workflow"
put tools/act/action.yml "runs:\n  using: composite\n  steps:\n    - uses: $pinned"
expect "a pinned local action" pass "2 file(s)"
put tools/act/action.yml "runs:\n  using: composite\n  steps:\n    - uses: o/r@v1"
expect "an unpinned step inside a local action" fail "tools/act/action.yml:4"

fresh
steps "      - run: true"
put .github/actions/unused/action.yaml "runs:\n  using: composite\n  steps:\n    - uses: o/r@v1"
expect "an action file no workflow names" fail "action.yaml:4"

fresh
steps "      - uses: ./act"
printf '/act/\n' > "$repo/.gitignore"
put act/action.yml "runs:\n  using: composite\n  steps:\n    - uses: o/r@v1"
expect "an ignored local action is still followed" fail "act/action.yml:4"

fresh
put "$wf" "jobs:\n  a:\n    uses: ./shared/w.yml"
put shared/w.yml "jobs:\n  b:\n    steps:\n      - uses: o/r@v1"
expect "an unpinned step in a local reusable workflow" fail "shared/w.yml:4"

fresh
steps "      - uses: ./../outside"
# A pinned action beside the repository, so only the `..` rule can refuse it (`put` writes inside the repository).
mkdir -p "$tmp/outside"
printf 'runs:\n  using: composite\n  steps:\n    - uses: %s\n' "$pinned" > "$tmp/outside/action.yml"
expect "a local path that leaves the repository" fail "no action or workflow"

fresh
put "$wf" "jobs:\n  a:\n    steps:\n      - uses: $pinned\n---\njobs:\n  b:\n    steps:\n      - uses: o/r@v1"
expect "an unpinned step in a second YAML document" fail "ci.yml:9"

fresh
steps "      - uses: ./act"
put act/action.yml "runs:\n  using: docker\n  image: docker://alpine:3"
expect "a local action on a docker tag" fail "runs.image"
put act/action.yml "runs:\n  using: docker\n  image: alpine:3"
expect "a local action on an image without docker://" fail "runs.image"
put act/action.yml "runs:\n  using: docker\n  image: docker://alpine@sha256:$digest"
expect "a local action on a docker digest" pass
put act/action.yml "runs:\n  using: docker\n  image: Dockerfile"
put act/Dockerfile "FROM alpine"
expect "a local action with its own Dockerfile" pass
put act/action.yml "runs:\n  using: docker\n  image: docker://alpine:3\n  image: Dockerfile"
expect "a repeated image key" fail "act/action.yml:3: runs.image"
put act/action.yml "runs:\n  using: docker\n  image: docker://alpine:3\nruns:\n  using: docker\n  image: Dockerfile"
expect "a repeated runs key" fail "act/action.yml:3: runs.image"

# A root git cannot read: one line that carries git's own reason.
out="$(bash "$check" "$tmp/missing" 2>&1)"
got=$?
if [[ "$got" != 0 && "$out" == "check_action_pins: git cannot list"*"fatal:"* && "$out" != *$'\n'* ]]; then
	echo "ok: a root folder that does not exist"
else
	echo "FAIL: a root folder that does not exist (exit $got): $out"
	fail=1
fi

exit $fail
