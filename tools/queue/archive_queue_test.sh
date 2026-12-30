#!/usr/bin/env bash
# Self-test of archive_queue.sh: which lines move, that no line is lost when another session writes during the move,
# and that a move which cannot be done safely changes nothing. Works on temporary files only.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/archive_queue.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0
q="$tmp/queue.md"
a="$tmp/queue-archive.md"

check() { # check <description> <command>...
	local what="$1"
	shift
	if "$@"; then echo "ok: $what"; else echo "FAIL: $what"; fail=1; fi
}
same() { diff <(printf '%s\n' "$2") "$1"; }
fresh() {
	rm -rf "$tmp"/queue*
	cat > "$q" <<'Q'
# Auto-implement queue

DONE: #11 route lines, merged.
DONE: #11 and #20 share a file.
Free text with no issue.
## Queue (older)
| 11 | 30 | merged | local_a |
| 20 | - | building | local_b |
- #11 builder
   - session local_c
- #20 builder
   - session local_d, after #11

## WAITING LIST (rule)
`WAITING #<issue> local_<id> | after #<other> is <ready | merged>`
SENT #11 local_e | after #12 is merged
WAITING #11 local_f | after #12 is merged
SENT #20 local_g | after #11 is merged

## ORCHESTRATORS
#11 local_h
#20 local_i

## NOTES
#11 (orchestrator): merged.
#20 (orchestrator): waits for #11.
#110 (orchestrator): building.
Plain note about #11.
Q
}

fresh
check "the move succeeds" bash "$script" "$q" 11 12
check "what stays" same "$q" '# Auto-implement queue

DONE: #11 and #20 share a file.
Free text with no issue.
## Queue (older)
| 20 | - | building | local_b |
- #20 builder
   - session local_d, after #11

## WAITING LIST (rule)
`WAITING #<issue> local_<id> | after #<other> is <ready | merged>`
WAITING #11 local_f | after #12 is merged
SENT #20 local_g | after #11 is merged

## ORCHESTRATORS
#20 local_i

## NOTES
#20 (orchestrator): waits for #11.
#110 (orchestrator): building.
Plain note about #11.'
check "what is archived" same "$a" 'DONE: #11 route lines, merged.
| 11 | 30 | merged | local_a |
- #11 builder
   - session local_c
SENT #11 local_e | after #12 is merged
#11 local_h
#11 (orchestrator): merged.'
check "nothing is left behind" bash -c '! ls "$1".lock "$1".before-move 2>/dev/null' _ "$q"

cp "$q" "$tmp/again"
check "a second move finds nothing" bash "$script" "$q" 11 12
check "and leaves the file alone" cmp -s "$q" "$tmp/again"

# A line appended between the split and the swap, and one written to the old file after the swap (a writer that had it
# open), must both be in the queue afterwards.
fresh
cat > "$tmp/append.sh" <<'H'
#!/usr/bin/env bash
case "$1" in
	split) echo "#20 added before the swap" >> "$2" ;;
	swapped) echo "#20 added to the old file" >> "$3" ;;
esac
H
chmod +x "$tmp/append.sh"
check "the move succeeds with writers" env QUEUE_TEST_HOOK="$tmp/append.sh" bash "$script" "$q" 11
check "the line added before the swap is kept" grep -qx '#20 added before the swap' "$q"
check "the line added to the old file is kept" grep -qx '#20 added to the old file' "$q"

fresh
printf '#20 half a li' >> "$q"
check "the move succeeds with an unfinished last line" bash "$script" "$q" 11
check "the unfinished line is kept as it was" bash -c '[[ "$(tail -n 1 "$1")" == "#20 half a li" && -n "$(tail -c 1 "$1")" ]]' _ "$q"

fresh
sed 's/\r*$/\r/' "$q" > "$tmp/crlf" && cp "$tmp/crlf" "$q"
check "a CRLF file moves too" bash "$script" "$q" $'11\r\n12\r'
check "CRLF endings stay" grep -qU $'^#20 local_i\r$' "$q"
check "the closed line is gone" bash -c '! grep -q "^#11 local_h" "$1"' _ "$q"

# Appends from another process during real moves: every line must be in the queue.
fresh
(for i in $(seq 1 200); do echo "#20 stress $i" >> "$q"; done) &
for _ in 1 2 3; do
	echo "#11 again" >> "$q"
	bash "$script" "$q" 11 > /dev/null || echo "  (a move was refused)"
done
wait
check "200 lines appended during moves are all there" test "$(grep -c '^#20 stress ' "$q")" -eq 200

fresh
cp "$q" "$tmp/before"
cat > "$tmp/edit.sh" <<'H'
#!/usr/bin/env bash
[[ "$1" != split ]] || { sed 's/WAITING #11 /SENT #11 /' "$2" > "$2.new" && cat "$2.new" > "$2" && rm "$2.new"; }
H
chmod +x "$tmp/edit.sh"
check "an edit during the move stops it" bash -c '! QUEUE_TEST_HOOK="$1" bash "$2" "$3" 11' _ "$tmp/edit.sh" "$script" "$q"
check "the edited queue keeps every line" test "$(wc -l < "$q")" -eq "$(wc -l < "$tmp/before")"

fresh
cp "$q" "$tmp/before"
mkdir "$q.lock"
check "a held lock stops the move" bash -c '! bash "$1" "$2" 11' _ "$script" "$q"
check "and changes nothing" cmp -s "$q" "$tmp/before"
rmdir "$q.lock"
check "no issue numbers is wrong use" bash -c 'bash "$1" "$2"; [[ $? == 2 ]]' _ "$script" "$q"
check "a word as a number is wrong use" bash -c 'bash "$1" "$2" merged; [[ $? == 2 ]]' _ "$script" "$q"
check "a missing file is wrong use" bash -c 'bash "$1" "$2/no.md" 11; [[ $? == 2 ]]' _ "$script" "$tmp"

exit $fail
