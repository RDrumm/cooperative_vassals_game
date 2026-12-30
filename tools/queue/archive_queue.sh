#!/usr/bin/env bash
# Moves the lines of finished issues out of the auto-implement queue file into the archive file next to it (#535).
# Usage: bash tools/queue/archive_queue.sh <queue file> <closed issue number>...
# The archive is the queue file's name with "-archive" before ".md".
#
# Which lines move:
# - a line that starts with an issue number ("#12 ", "- #12 ", "SENT #12 ", a table row "| 12 |") moves when that
#   issue is closed;
# - a "WAITING" line never moves;
# - any other line moves only when it stands outside "## ORCHESTRATORS", "## WAITING LIST" and "## NOTES", names at
#   least one "#<issue>", and every one it names is closed;
# - an indented line stays with the line above it: it moves with it, unless it names an open issue.
# Everything else stays, headings included.
#
# Other sessions append to the file while this runs. The old file is kept under a second name (a hard link) across the
# swap, so a line written to it late is copied over. A change above the end of the file during the run stops the move
# with nothing changed in the queue. Lines are archived before they leave the queue, so a stopped run can repeat a line
# in the archive but not lose one.
# QUEUE_TEST_HOOK is for the self-test only: a program run as "<hook> <stage> <queue> <old file>".
# Exit: 0 done (also when there is nothing to move), 1 the move did not happen or needs a look, 2 wrong use.
set -u

usage() { echo "usage: archive_queue.sh <queue file> <closed issue number>..." >&2; exit 2; }
(($# >= 2)) || usage
queue="$1"
shift
[[ -f "$queue" ]] || { echo "no queue file: $queue" >&2; exit 2; }
closed=" "
for n in "$@"; do
	for part in ${n//[$'\r\n,#']/ }; do
		[[ "$part" =~ ^[0-9]+$ ]] || { echo "not an issue number: $part" >&2; exit 2; }
		closed+="$part "
	done
done
[[ "$closed" != " " ]] || usage
archive="${queue%.md}-archive.md"

lock="$queue.lock"
mkdir "$lock" 2>/dev/null || { echo "another move holds $lock (remove that folder if none is running)" >&2; exit 1; }
snap="$lock/snap" kept="$lock/kept" moved="$lock/moved" old="$queue.before-move"
keep_old=0
cleanup() {
	rm -rf "$lock"
	((keep_old)) || rm -f "$old"
}
trap cleanup EXIT

hook() { [[ -z "${QUEUE_TEST_HOOK:-}" ]] || "$QUEUE_TEST_HOOK" "$1" "$queue" "$old"; }
size_of() { wc -c < "$1" | tr -d ' '; }

cp "$queue" "$snap" || exit 1
size="$(size_of "$snap")"
# A last line without its newline may still be being written: leave it to the tail copy below.
if ((size > 0)) && [[ -n "$(tail -c 1 "$snap")" ]]; then
	size=$((size - $(tail -n 1 "$snap" | wc -c)))
fi

: > "$kept"
: > "$moved"
head -c "$size" "$snap" | LC_ALL=C awk -v BINMODE=3 -v closed="$closed" -v kept="$kept" -v moved="$moved" '
	function is_closed(n) { return index(closed, " " n " ") > 0 }
	# 1 when the text names at least one issue and all it names are closed, 0 when it names none, -1 otherwise.
	function named(t,    found) {
		found = 0
		while (match(t, /#[0-9]+/)) {
			if (!is_closed(substr(t, RSTART + 1, RLENGTH - 1))) return -1
			found = 1
			t = substr(t, RSTART + RLENGTH)
		}
		return found
	}
	{
		line = $0
		sub(/\r$/, "", line)
		go = 0
		if (line ~ /^#+ / || line ~ /^# *$/) {
			if (line ~ /^## (ORCHESTRATORS|WAITING LIST|NOTES)/) known = 1
			else if (line ~ /^##? /) known = 0
		} else if (line ~ /^[ \t]*(- )?WAITING/) {
			go = 0
		} else if (match(line, /^(- |SENT |\| *)?#?[0-9]+/) && line ~ /^(- #|SENT #|#|\| *#?[0-9]+ *\|)/) {
			owner = substr(line, RSTART, RLENGTH)
			gsub(/[^0-9]/, "", owner)
			go = is_closed(owner)
		} else if (line ~ /^[ \t]+[^ \t]/ && attached) {
			# An indented line belongs to the line above it.
			go = last && named(line) >= 0
		} else if (!known) {
			go = named(line) == 1
		}
		last = go
		attached = line !~ /^[ \t]*$/
		print $0 > (go ? moved : kept)
	}
' || exit 1

if [[ ! -s "$moved" ]]; then
	echo "nothing to move"
	exit 0
fi

hook split
rm -f "$old"
ln "$queue" "$old" || exit 1
cmp -s -n "$size" "$old" "$snap" || { echo "the queue file was edited during the move; run it again" >&2; exit 1; }
cat "$moved" >> "$archive" || exit 1
copied="$(size_of "$old")"
tail -c "+$((size + 1))" "$old" | head -c "$((copied - size))" >> "$kept" || exit 1

swapped=0
for _ in 1 2 3 4 5; do
	if mv -f "$kept" "$queue" 2>/dev/null; then swapped=1; break; fi
	sleep 1
done
((swapped)) || { echo "could not replace the queue file (is it open elsewhere?); run it again" >&2; exit 1; }
hook swapped

# A writer that opened the file before the swap writes into the old one: give it a moment, then copy what it wrote.
sleep 1
if ! cmp -s -n "$size" "$old" "$snap"; then
	keep_old=1
	echo "the old file was edited during the swap: compare $old with the queue file, then delete it" >&2
	exit 1
fi
late="$(size_of "$old")"
if ((late > copied)); then
	tail -c "+$((copied + 1))" "$old" | head -c "$((late - copied))" >> "$queue" || { keep_old=1; exit 1; }
fi
echo "moved $(wc -l < "$moved" | tr -d ' ') lines to $archive"
