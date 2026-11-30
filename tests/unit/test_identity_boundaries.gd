extends GutTest
## Covers the boundaries of NameRules and SessionStore as tables: which display names are accepted
## and which saved files count as an identity.

const STORE_PATH := "user://test_identity_boundaries.json"
const URL := "http://127.0.0.1:3000"


func before_each() -> void:
	DirAccess.remove_absolute(STORE_PATH)


func after_each() -> void:
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _write_raw(content: String) -> void:
	var file := FileAccess.open(STORE_PATH, FileAccess.WRITE)
	file.store_string(content)
	file.close()


## Names of 1 to 24 characters are accepted after trimming; characters are counted, not bytes.
func test_name_length_boundaries() -> void:
	var accepted := {
		"a": "a",
		"  Alice  ": "Alice",
		"\t Bob \n": "Bob",
		"a b": "a b",
		"a".repeat(24): "a".repeat(24),
		"  %s  " % "b".repeat(24): "b".repeat(24),
		"é".repeat(24): "é".repeat(24),
		"😀".repeat(24): "😀".repeat(24),
		"\u00a0Alice\u00a0": "Alice",
		"\u3000Alice\u3000": "Alice",
		" \u00a0\t\u3000 Bob \u3000\n\u00a0 ": "Bob",
		"a\u00a0b": "a\u00a0b",
		"a\u3000b": "a\u3000b",
		"\u3000%s\u00a0" % "c".repeat(24): "c".repeat(24),
	}
	for raw: String in accepted:
		assert_eq(NameRules.normalize(raw), accepted[raw], raw.c_escape())
	var refused: Array[String] = ["", " ", "   \t\n ", "a".repeat(25), "😀".repeat(25)]
	refused.append_array(["\u00a0", "\u3000", "\u00a0 \u3000\t\u00a0"])
	refused.append("\u3000%s" % "a".repeat(25))
	for raw: String in refused:
		assert_eq(NameRules.normalize(raw), "", raw.c_escape())


## Exactly the characters the server's `trim()` removes are trimmed from both ends, and a name made
## only of them is refused. Their neighbours are kept, and a control character `trim()` leaves in
## place still refuses the name.
func test_name_trimmed_character_boundaries() -> void:
	var trimmed: Array[int] = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680]
	trimmed.append_array(range(0x2000, 0x200b))
	trimmed.append_array([0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff])
	for code in trimmed:
		var edge := String.chr(code)
		var label := "U+%04X" % code
		assert_eq(NameRules.normalize(edge + "a"), "a", label + " first")
		assert_eq(NameRules.normalize("a" + edge), "a", label + " last")
		assert_eq(NameRules.normalize(edge + edge), "", label + " alone")
	var kept: Array[int] = [0x21, 0xa1, 0x167f, 0x1681, 0x180e, 0x1fff, 0x200b]
	kept.append_array([0x2027, 0x202a, 0x202e, 0x2030, 0x205e, 0x2060])
	kept.append_array([0x2fff, 0x3001, 0xfefe, 0xff00])
	for code in kept:
		var name := "%sa%s" % [String.chr(code), String.chr(code)]
		assert_eq(NameRules.normalize(name), name, "U+%04X kept" % code)
	for code: int in [0x01, 0x08, 0x0e, 0x1c, 0x1f, 0x85]:
		var edge := String.chr(code)
		assert_eq(NameRules.normalize(edge + "a"), "", "U+%04X first" % code)
		assert_eq(NameRules.normalize("a" + edge), "", "U+%04X last" % code)


## A control character or a line or paragraph separator inside the name refuses it, as does a
## control character `trim()` leaves at an end; the characters just outside those ranges are
## accepted.
func test_name_control_character_boundaries() -> void:
	for code: int in [0x01, 0x09, 0x0a, 0x1f, 0x7f, 0x80, 0x85, 0x9f, 0x2028, 0x2029]:
		var inside := "a%sb" % String.chr(code)
		assert_eq(NameRules.normalize(inside), "", "U+%04X inside" % code)
	for code: int in [0x7f, 0x9f]:
		assert_eq(NameRules.normalize(String.chr(code) + "a"), "", "U+%04X first" % code)
		assert_eq(NameRules.normalize("a" + String.chr(code)), "", "U+%04X last" % code)
	for code: int in [0x20, 0x21, 0x7e, 0xa0, 0xa1, 0x2027, 0x202a]:
		var inside := "a%sb" % String.chr(code)
		assert_eq(NameRules.normalize(inside), inside, "U+%04X inside" % code)


## A saved file counts as unregistered unless it is a JSON object with a non-empty string account
## id and token, and a server URL (when present) that is a string naming this server.
func test_unusable_saved_files() -> void:
	var tail := ', "server_url": "%s"}' % URL
	var contents: Array[String] = [
		"",
		"{not json",
		"[]",
		"5",
		"null",
		"{}",
		'{"account_id": "x"' + tail,
		'{"token": "t"' + tail,
		'{"account_id": 5, "token": "t"' + tail,
		'{"account_id": "x", "token": 5' + tail,
		'{"account_id": null, "token": "t"' + tail,
		'{"account_id": "x", "token": null' + tail,
		'{"account_id": "", "token": "t"' + tail,
		'{"account_id": "x", "token": ""' + tail,
		'{"account_id": "x"}',
		'{"token": 5}',
		'{"account_id": "x", "token": "t", "server_url": ""}',
		'{"account_id": "x", "token": "t", "server_url": 5}',
		'{"account_id": "x", "token": "t", "server_url": null}',
		'{"account_id": "x", "token": "t", "server_url": ["%s"]}' % URL,
		'{"account_id": "x", "token": "t", "server_url": "http://127.0.0.1:3001"}',
	]
	for content: String in contents:
		_write_raw(content)
		assert_true(SessionStore.new(URL, STORE_PATH).read().is_empty(), content)
		var session := Session.new(FakeApiClient.new(), SessionStore.new(URL, STORE_PATH))
		session.load_saved()
		assert_false(session.is_registered(), content)


## The smallest usable files read back as exactly the account id and token.
func test_usable_saved_files() -> void:
	var contents: Array[String] = [
		'{"account_id": "x", "token": "t", "server_url": "%s"}' % URL,
		'{"account_id": "x", "token": "t", "server_url": " %s/ "}' % URL,
		'{"account_id": "x", "token": "t", "server_url": "%s", "extra": 1}' % URL,
	]
	for content: String in contents:
		_write_raw(content)
		var read := SessionStore.new(URL, STORE_PATH).read()
		assert_eq(read, { "account_id": "x", "token": "t" }, content)


## With no file at all there is no identity, and reading does not create one.
func test_missing_file_is_unregistered() -> void:
	assert_true(SessionStore.new(URL, STORE_PATH).read().is_empty())
	assert_false(FileAccess.file_exists(STORE_PATH))
