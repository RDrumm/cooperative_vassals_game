class_name NameRules
extends RefCounted
## Display name rules, mirroring the server: trimmed, 1 to 24 characters, no control characters.

const MAX_LENGTH := 24


## Returns the trimmed name, or "" when it breaks a rule.
static func normalize(raw: String) -> String:
	var trimmed := raw.strip_edges()
	if trimmed.is_empty() or trimmed.length() > MAX_LENGTH:
		return ""
	for index in trimmed.length():
		var code := trimmed.unicode_at(index)
		if code < 0x20 or (code >= 0x7f and code <= 0x9f) or code == 0x2028 or code == 0x2029:
			return ""
	return trimmed
