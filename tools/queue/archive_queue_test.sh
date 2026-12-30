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

# No line about an open issue (20, 397) moves from outside the three sections, whatever it starts with.
rm -rf "$tmp"/queue*
cat > "$q" <<'Q'
# Auto-implement queue

TUTORIAL: outline https://example.test/o/r/issues/397 (tracking); roadmap part added to #11.
| 1 | #20 | building |
- #11 merged; #20 local_z still waits for GO
Note about #20: wait until
#11 is merged, then restart it.

Another note on #20, which
runs on
past #11 too.
DONE: #11 alone, after a full stop.
Old note: https://example.test/o/r/issues/11 is done.
| 11 | 30 | merged |

## NOTES
#11 (orchestrator): merged, GO sent to #20.
Q
check "the move succeeds with open issues named" bash "$script" "$q" 11
check "lines about open issues stay" same "$q" '# Auto-implement queue

TUTORIAL: outline https://example.test/o/r/issues/397 (tracking); roadmap part added to #11.
| 1 | #20 | building |
- #11 merged; #20 local_z still waits for GO
Note about #20: wait until
#11 is merged, then restart it.

Another note on #20, which
runs on
past #11 too.

## NOTES'
check "lines about closed issues only move" same "$a" 'DONE: #11 alone, after a full stop.
Old note: https://example.test/o/r/issues/11 is done.
| 11 | 30 | merged |
#11 (orchestrator): merged, GO sent to #20.'

# An edit during the swap keeps the old file; no later run may delete it or move anything.
fresh
cat > "$tmp/late-edit.sh" <<'H'
#!/usr/bin/env bash
[[ "$1" != swapped ]] || { sed 's/WAITING #11 /SENT #11 /' "$3" > "$3.new" && cat "$3.new" > "$3" && rm "$3.new"; }
H
chmod +x "$tmp/late-edit.sh"
check "an edit of the old file is reported" bash -c '! QUEUE_TEST_HOOK="$1" bash "$2" "$3" 11' _ "$tmp/late-edit.sh" "$script" "$q"
check "and the old file is kept" grep -q '^SENT #11 local_f' "$q.before-move"
cp "$q" "$tmp/before"
cp "$q.before-move" "$tmp/old-before"
check "the next run refuses" bash -c '! bash "$1" "$2" 11 2> "$3"' _ "$script" "$q" "$tmp/err"
check "and says what to do" grep -q 'compare it with the queue file.*then delete it' "$tmp/err"
check "and deletes nothing" cmp -s "$q.before-move" "$tmp/old-before"
check "and changes nothing" cmp -s "$q" "$tmp/before"
check "and so does a run with nothing to move" bash -c '! bash "$1" "$2" 999' _ "$script" "$q"
check "still with the old file there" cmp -s "$q.before-move" "$tmp/old-before"

# A new file put in the queue's place just before the rename ("sed -i") must not be overwritten.
fresh
cat > "$tmp/replace.sh" <<'H'
#!/usr/bin/env bash
[[ "$1" != swap ]] || { { cat "$2"; echo "#20 new note"; } > "$2.new" && mv -f "$2.new" "$2"; }
H
chmod +x "$tmp/replace.sh"
check "a replaced file stops the move" bash -c '! QUEUE_TEST_HOOK="$1" bash "$2" "$3" 11' _ "$tmp/replace.sh" "$script" "$q"
check "the replacing file is kept" grep -qx '#20 new note' "$q"
check "with every line" grep -qx '#11 local_h' "$q"
check "and nothing is left behind" bash -c '! ls "$1".lock "$1".before-move 2>/dev/null' _ "$q"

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
