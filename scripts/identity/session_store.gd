class_name SessionStore
extends RefCounted
## Saves `{account_id, token}` to a JSON file. Writes go to a temp file first, then replace the
## real one, so a crash mid-write never leaves a half-written identity.

const DEFAULT_PATH := "user://session.json"

var path: String


func _init(p_path: String = DEFAULT_PATH) -> void:
	path = p_path


## Returns `{"account_id": String, "token": String}`, or an empty Dictionary when there is no
## usable saved identity. A missing, unreadable or corrupt file counts as unregistered.
func read() -> Dictionary:
	if not FileAccess.file_exists(path):
		return { }
	var json := JSON.new()
	if json.parse(FileAccess.get_file_as_string(path)) != OK:
		return { }
	var parsed: Variant = json.data
	if not parsed is Dictionary:
		return { }
	var data: Dictionary = parsed
	var account_id: Variant = data.get("account_id")
	var token: Variant = data.get("token")
	if not account_id is String or not token is String:
		return { }
	var id_text: String = account_id
	var token_text: String = token
	if id_text.is_empty() or token_text.is_empty():
		return { }
	return { "account_id": id_text, "token": token_text }


## Returns true when the identity was written and moved into place.
func write(account_id: String, token: String) -> bool:
	var temp_path := path + ".tmp"
	var file := FileAccess.open(temp_path, FileAccess.WRITE)
	if file == null:
		return false
	file.store_string(JSON.stringify({ "account_id": account_id, "token": token }))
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
