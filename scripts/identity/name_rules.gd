class_name NameRules
extends RefCounted
## Display name rules, mirroring the server: trimmed as its `trim()` does, 1 to 24 characters, no
## control characters.

const MAX_LENGTH := 24
## The characters JavaScript's `trim()` removes, as inclusive [first, last] code point ranges.
const TRIMMED_RANGES: Array[Array] = [
	[0x09, 0x0d],
	[0x20, 0x20],
	[0xa0, 0xa0],
	[0x1680, 0x1680],
	[0x2000, 0x200a],
	[0x2028, 0x2029],
	[0x202f, 0x202f],
	[0x205f, 0x205f],
	[0x3000, 0x3000],
	[0xfeff, 0xfeff],
]


## Returns the trimmed name, or "" when it breaks a rule.
static func normalize(raw: String) -> String:
	var trimmed := _trim(raw)
	if trimmed.is_empty() or trimmed.length() > MAX_LENGTH:
		return ""
	for index in trimmed.length():
		var code := trimmed.unicode_at(index)
		if code < 0x20 or (code >= 0x7f and code <= 0x9f) or code == 0x2028 or code == 0x2029:
			return ""
	return trimmed


static func _trim(raw: String) -> String:
	var start := 0
	var end := raw.length()
	while start < end and _is_trimmed(raw.unicode_at(start)):
		start += 1
	while end > start and _is_trimmed(raw.unicode_at(end - 1)):
		end -= 1
	return raw.substr(start, end - start)


static func _is_trimmed(code: int) -> bool:
	for span: Array in TRIMMED_RANGES:
		if code >= span[0] and code <= span[1]:
			return true
	return false
