# check_secrets.sh regression corpus

Test data for `tools/android/check_secrets.sh`, kept apart from the script so a later replacement (issue #147) can use it
as its acceptance test. `tools/android/corpus_check.sh` runs each case in a scratch folder.

- `must_flag/`: everything the OLD script (main before PR 139, frozen as `old_check_secrets.sh`) flagged. Must be
  flagged by the old and the new script. Never delete a case to make a change pass.
- `must_pass/`: legitimate content that must not be flagged by the old or the new script.
- `new_flag/`: leaks the old script missed. Must be flagged by the new script and missed by the old one.

Each set has `lines.txt` (one line of file content per case; blank lines and lines starting with `#` are ignored) and
`names.txt` (`path<TAB>content`; content goes through `printf %b`, so `\n` and `\xHH` work).
All values are fake. This folder is not exempt from the scan: the data is stored encoded and scanned like everything else.
