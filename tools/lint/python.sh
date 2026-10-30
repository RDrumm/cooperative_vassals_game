#!/usr/bin/env bash
# Finds a working Python interpreter and sets the PYTHON array. Source this, do not run it.

PYTHON=()
for candidate in python3 python py; do
	if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys' >/dev/null 2>&1; then
		PYTHON=("$candidate")
		break
	fi
done

if [[ ${#PYTHON[@]} -eq 0 ]]; then
	for dir in "$LOCALAPPDATA"/Programs/Python/Python3*; do
		if [[ -x "$dir/python.exe" ]]; then
			PYTHON=("$dir/python.exe")
			break
		fi
	done
fi

if [[ ${#PYTHON[@]} -eq 0 ]]; then
	echo "Python 3 not found; install it to use gdlint." >&2
	return 1 2>/dev/null || exit 1
fi
