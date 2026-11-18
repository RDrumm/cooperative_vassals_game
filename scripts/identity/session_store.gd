class_name SessionStore
extends RefCounted
## Saves `{account_id, token, server_url}` to a JSON file. Writes go to a temp file first, then
## replace the real one, so a crash mid-write never leaves a half-written identity.
## The identity belongs to the server it was created against (#61): when this build talks to a
## different server, `read` answers "no account" so the app shows first run instead of sending a
## token that server never issued. The file is left as it is until a new account replaces it.

const DEFAULT_PATH := "user://session.json"

var path: String
## The build's server URL; saved with each identity and compared on every read.
var server_url: String


func _init(p_server_url: String, p_path: String = DEFAULT_PATH) -> void:
	server_url = p_server_url
	path = p_path


## True when two server URLs name the same server: surrounding spaces and trailing `/` are ignored.
static func same_server(a: String, b: String) -> bool:
	return _normalize(a) == _normalize(b)


static func _normalize(url: String) -> String:
	var text := url.strip_edges()
	while text.ends_with("/"):
		text = text.left(-1)
	return text


## Returns `{"account_id": String, "token": String}`, or an empty Dictionary when there is no
## usable saved identity for this build's server. A missing, unreadable or corrupt file counts as
## unregistered, and so does an identity saved for another server (the file is kept).
func read() -> Dictionary:
	var data := _parse()
	if data.is_empty():
		return { }
	var id_text: String = data["account_id"]
	var token_text: String = data["token"]
	var identity := { "account_id": id_text, "token": token_text }
	if not data.has("server_url"):
		# An identity saved before #61 has no server: adopt it for this build's server and stamp it.
		# Remove when: no device still has a session.json saved before #61.
		if not write(id_text, token_text):
			push_warning("Could not record the server for the saved identity.")
		return identity
	var saved_url: Variant = data["server_url"]
	if not saved_url is String or not same_server(str(saved_url), server_url):
		return { }
	return identity


## The file's non-empty `account_id` and `token` strings plus `server_url` if present (any type),
## or an empty Dictionary when the file is missing, unreadable or incomplete.
func _parse() -> Dictionary:
	if not FileAccess.file_exists(path):
		return { }
	var json := JSON.new()
	if json.parse(FileAccess.get_file_as_string(path)) != OK or not json.data is Dictionary:
		return { }
	var data: Dictionary = json.data
	var account_id: Variant = data.get("account_id")
	var token: Variant = data.get("token")
	if not account_id is String or not token is String:
		return { }
	if str(account_id).is_empty() or str(token).is_empty():
		return { }
	var result := { "account_id": str(account_id), "token": str(token) }
	if data.has("server_url"):
		result["server_url"] = data["server_url"]
	return result


## Saves the identity for this build's server. Returns true when it was written and moved into
## place.
func write(account_id: String, token: String) -> bool:
	var temp_path := path + ".tmp"
	var file := FileAccess.open(temp_path, FileAccess.WRITE)
	if file == null:
		return false
	file.store_string(
		JSON.stringify({ "account_id": account_id, "token": token, "server_url": server_url })
	)
	var write_error := file.get_error()
	file.close()
	if write_error != OK or DirAccess.rename_absolute(temp_path, path) != OK:
		DirAccess.remove_absolute(temp_path)
		return false
	return true


## Removes the saved identity. If the file cannot be deleted it is overwritten with an empty
## object, which reads as unregistered. Returns true when no usable identity remains on disk.
func clear() -> bool:
	if not FileAccess.file_exists(path):
		return true
	if DirAccess.remove_absolute(path) == OK:
		return true
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		return false
	file.store_string("{}")
	file.close()
	return read().is_empty()
