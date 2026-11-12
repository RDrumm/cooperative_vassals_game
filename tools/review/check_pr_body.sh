#!/usr/bin/env bash
# Checks the review section of a PR body (format: "REVIEW NOTE FORMAT" in .claude/skills/auto-implement/SKILL.md).
# Usage: check_pr_body.sh [--security-sensitive] [body-file]   (reads stdin when no file or "-" is given)
# Looks only at the section that starts at the heading "## Review" (or "## Reviews") and ends at the next "## "
# heading, so a rendered example elsewhere in the body is ignored. Each "### " block in it is one review.
# Exits 1 and prints every problem when the section is missing, has a line that is only "Not yet reviewed", has
# an `Open` row, has a summary line ("Outcome: ...") that does not match its table, or (with --security-sensitive)
# has no block headed "Security review". The body is untrusted text: it is only read, never evaluated.
# It also fails, naming the block and the body line, where GitHub would render a table wrong: a carriage return
# inside a line (CRLF line endings are fine; any other CR is a line break to GitHub, so the rest of the line becomes
# a junk table row or plain text), a plain text line right after a table's rows (only a blank line or the start of
# another block - list item, quote, code fence, rule, heading - ends a table; GitHub turns a plain line into an extra
# junk row), a row or separator whose cell count differs from the header's, or a "|" line that is in no table (a
# blank line splitting a table). Cells are counted as GitHub splits them: "\|" stays in its cell, but a bare "|"
# splits it even inside backticks.
# Limit: code blocks are not recognised, so a "|" line inside a fenced or indented code block in the review section
# fails as "not in a table".
set -uo pipefail

security=0
file=-
for arg in "$@"; do
	case "$arg" in
		--security-sensitive) security=1 ;;
		-) file=- ;;
		-*) echo "usage: $0 [--security-sensitive] [body-file]" >&2; exit 2 ;;
		*) file="$arg" ;;
	esac
done
if [[ "$file" != - && ! -r "$file" ]]; then
	echo "cannot read $file" >&2
	exit 2
fi

# A line that is only "Not yet reviewed" (see the use below). $' 	' keeps tabs out of the pattern text.
sp=$' 	'
placeholder="^[$sp*_>]*not yet reviewed([$sp]*\([^)]*\))?[$sp.*_]*\$"
sep_row='^:?-+:?$'
# A line (leading spaces trimmed) that starts another block and so ends a table without a blank line: a list item,
# a quote, a code fence, a thematic break or a heading.
block_start='^([-*+]([[:space:]]|$)|[0-9]{1,9}[.)]([[:space:]]|$)|>|```|~~~|#{1,6}([[:space:]]|$)|(\*[[:space:]]*){3,}$|(-[[:space:]]*){3,}$|(_[[:space:]]*){3,}$)'

problems=()
in_section=0
seen_section=0
blocks=0
has_security_block=0
block_title=""
block_summary=""
declare -A rows=([Fixed]=0 [Deferred]=0 [Dropped]=0 [Open]=0)
table_rows=0
lineno=0
table_cols=0 # cell count of the current table's header; 0 when not inside a table
head_cols=0  # cell count of a "|" line that may be a header (waiting for the separator row on the next line)
head_line=0
head_where=""

# count_cells <row>: sets cells to the number of cells GitHub sees in a table row (leading spaces already trimmed).
# As on GitHub, only a backslash-pipe pair is an escape ("\|" and "\\|" both keep the pipe in its cell); one
# leading and one trailing "|" are borders.
count_cells() {
	local s="${1//\\|/}" pipes
	s="${s%"${s##*[![:space:]]}"}"
	s="${s#|}"
	s="${s%|}"
	pipes="${s//[^|]/}"
	cells=$((${#pipes} + 1))
}

# end_table: a pending header that got no separator row is a "|" line outside any table.
end_table() {
	if ((head_cols)); then
		problems+=("$head_where: body line $head_line starts with \"|\" but is not in a table (no header and separator above it, or a blank line splits the table)")
	fi
	head_cols=0
	table_cols=0
}

# check_table_line <line>: checks one line of the review section against the table it is in, if any.
check_table_line() {
	local where="${block_title:-the review section}" trimmed="${1#"${1%%[![:space:]]*}"}" rest
	if [[ "$trimmed" != \|* ]]; then
		if [[ -z "$trimmed" ]]; then
			end_table
		elif ((table_cols)) && ! [[ "$trimmed" =~ $block_start ]]; then
			rest="$where: body line $lineno is plain text right after a table's rows (a row split over two lines?);"
			problems+=("$rest GitHub adds it to the table as an extra junk row (end a table with a blank line)")
		else
			end_table
		fi
		return
	fi
	count_cells "$trimmed"
	if ((table_cols)); then
		if ((cells != table_cols)); then
			problems+=("$where: body line $lineno: table row has $cells cells, the header has $table_cols")
		fi
	elif ((head_cols)); then
		rest="${trimmed//[[:space:]:|-]/}"
		if [[ -z "$rest" && "$trimmed" == *-* ]]; then
			if ((cells != head_cols)); then
				problems+=("$where: body line $lineno: separator row has $cells cells, the header has $head_cols")
			fi
			table_cols=$head_cols
			head_cols=0
		else
			end_table
			head_cols=$cells head_line=$lineno head_where="$where"
		fi
	else
		head_cols=$cells head_line=$lineno head_where="$where"
	fi
}

# finish_block: compares the summary line of the block just read with its table rows.
finish_block() {
	[[ -z "$block_title" ]] && return
	if ((table_rows > 0)); then
		if [[ -z "$block_summary" ]]; then
			problems+=("$block_title: no \"Outcome:\" summary line above the table")
		else
			local word want got
			for word in Fixed Deferred Dropped Open; do
				want=0
				if [[ "$block_summary" =~ ([0-9]+)[[:space:]]+${word,,} ]]; then want="${BASH_REMATCH[1]}"; fi
				got="${rows[$word]}"
				if ((want != got)); then
					problems+=("$block_title: summary says $want ${word,,} but the table has $got")
				fi
			done
		fi
	fi
	if ((${rows[Open]} > 0)); then
		problems+=("$block_title: ${rows[Open]} row(s) still Open (the review is not finished)")
	fi
}

while IFS= read -r line || [[ -n "$line" ]]; do
	lineno=$((lineno + 1))
	line="${line%$'\r'}" # CRLF line endings: GitHub renders those fine
	if [[ "$line" =~ ^##[[:space:]] || "$line" == "##" ]]; then
		end_table
		if [[ "$line" =~ ^##[[:space:]]+Reviews?[[:space:]]*$ ]]; then
			finish_block
			block_title=""
			in_section=1
			seen_section=1
		else
			finish_block
			block_title=""
			in_section=0
		fi
		continue
	fi
	((in_section)) || continue
	if [[ "$line" == *$'\r'* ]]; then
		cr_msg="${block_title:-the review section}: body line $lineno has a carriage return inside the line (GitHub"
		problems+=("$cr_msg starts a new line there; in a table the rest becomes a junk row)")
	fi
	# The placeholder is a line that is only the phrase (optional bold or quote marks, an optional parenthetical,
	# a full stop). The phrase quoted inside a finding or a table row does not count. Only spaces and tabs are
	# allowed around it, so a carriage return left by CRLF line endings is not tolerated here.
	if [[ "${line,,}" =~ $placeholder ]]; then
		problems+=("the review section still says \"Not yet reviewed\"")
	fi
	if [[ "$line" =~ ^###[[:space:]]+(.*[^[:space:]])[[:space:]]*$ ]]; then
		new_title="${BASH_REMATCH[1]}"
		end_table
		finish_block
		block_title="$new_title"
		blocks=$((blocks + 1))
		block_summary=""
		rows=([Fixed]=0 [Deferred]=0 [Dropped]=0 [Open]=0)
		table_rows=0
		if [[ "${block_title,,}" == "security review"* ]]; then has_security_block=1; fi
		continue
	fi
	check_table_line "$line"
	[[ -z "$block_title" ]] && continue
	if [[ "$line" =~ ^Outcome:[[:space:]]*(.*)$ ]]; then
		block_summary="${BASH_REMATCH[1]}"
	elif [[ "${line#"${line%%[![:space:]]*}"}" == \|* ]]; then
		line="${line#"${line%%[![:space:]]*}"}"
		IFS='|' read -r _ _ _ handling _ <<< "$line"
		handling="${handling#"${handling%%[![:space:]]*}"}"
		handling="${handling%"${handling##*[![:space:]]}"}"
		if [[ "$handling" =~ $sep_row ]]; then continue; fi # separator row, with or without alignment colons
		case "$handling" in
			Handling | "") ;; # header row and empty cell
			Fixed | Deferred | Dropped | Open)
				rows[$handling]=$((rows[$handling] + 1))
				table_rows=$((table_rows + 1))
				;;
			*) problems+=("$block_title: Handling \"$handling\" is not one of Open, Fixed, Deferred, Dropped") ;;
		esac
	fi
done < <(if [[ "$file" == - ]]; then cat; else cat "$file"; fi)
((in_section)) && end_table
finish_block

if ((!seen_section)); then
	problems+=("no review section: the body needs a \"## Review\" heading")
elif ((blocks == 0)); then
	problems+=("the review section has no \"### ...\" review block")
fi
if ((security && !has_security_block)); then
	problems+=("the PR is security-sensitive but has no \"### Security review\" block")
fi

if ((${#problems[@]} > 0)); then
	echo "PR body review check FAILED:"
	printf '  - %s\n' "${problems[@]}"
	exit 1
fi
echo "PR body review check passed ($blocks review block(s))."
