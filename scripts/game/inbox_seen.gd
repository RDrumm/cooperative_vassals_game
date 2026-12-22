class_name InboxSeen
extends RefCounted
## Which received messages the player has seen, for the unread count on the collapsed inbox (#369).
## A message is seen once the message lists were on screen with it. The inbox opens expanded, so
## the first poll marks what is there as seen; only messages that arrive while the inbox is
## collapsed or the Seats panel is open count as unseen.
## The seen ids are saved on this device (#370), per account and game, in a JSON file:
## `{"version": 1, "accounts": {account_id: {game_id: [message_id, ...]}}}`. Only ids are stored,
## never message text. A missing, corrupt or differently versioned file reads as nothing seen.
## Writes go to a temp file first, then replace the real one. `prune` drops the games an account no
## longer has. Without a path, account or game the ids are kept in memory only.

const DEFAULT_PATH := "user://seen_messages.json"
const VERSION := 1

var path: String
var account_id: String
var game_id: String

var _seen: Dictionary = { }


func _init(p_path: String = "", p_account_id: String = "", p_game_id: String = "") -> void:
	path = p_path
	account_id = p_account_id
	game_id = p_game_id
	if not _is_saved():
		return
	var games := _games_of(_read(path), account_id)
	var ids: Variant = games.get(game_id)
	if not ids is Array:
		return
	var id_list: Array = ids
	for id: Variant in id_list:
		if id is String:
			_seen[id] = true


## Marks every message in `messages` as seen, and saves when any of them is new.
func mark_seen(messages: Array[GameView.Message]) -> void:
	var added := false
	for message in messages:
		if not _seen.has(message.id):
			_seen[message.id] = true
			added = true
	if added and _is_saved():
		_save()


## How many of `messages` were not marked seen yet.
func unseen_count(messages: Array[GameView.Message]) -> int:
	var count := 0
	for message in messages:
		if not _seen.has(message.id):
			count += 1
	return count


## Forgets the saved ids of every game of `p_account_id` that is not in `game_ids`, so the file
## does not grow for ever. Other accounts are left alone; nothing is written when nothing changes.
static func prune(p_path: String, p_account_id: String, game_ids: Array[String]) -> void:
	var accounts := _read(p_path)
	var games := _games_of(accounts, p_account_id)
	var changed := false
	for id: Variant in games.keys():
		if not game_ids.has(str(id)):
			games.erase(id)
			changed = true
	if not changed:
		return
	if games.is_empty():
		accounts.erase(p_account_id)
	_write(p_path, accounts)


func _is_saved() -> bool:
	return not (path.is_empty() or account_id.is_empty() or game_id.is_empty())


## Reads the file again before writing, so the other games and accounts in it are kept.
func _save() -> void:
	var accounts := _read(path)
	var games := _games_of(accounts, account_id)
	games[game_id] = _seen.keys()
	accounts[account_id] = games
	_write(path, accounts)


## The file's `accounts` object, or an empty Dictionary when there is no usable file.
static func _read(p_path: String) -> Dictionary:
	if not FileAccess.file_exists(p_path):
		return { }
	var json := JSON.new()
	if json.parse(FileAccess.get_file_as_string(p_path)) != OK or not json.data is Dictionary:
		return { }
	var data: Dictionary = json.data
	var version: Variant = data.get("version")
	var accounts: Variant = data.get("accounts")
	if not GameView.is_num(version) or int(version) != VERSION or not accounts is Dictionary:
		return { }
	return accounts


## The account's `{game_id: ids}` object, or an empty Dictionary.
static func _games_of(accounts: Dictionary, p_account_id: String) -> Dictionary:
	var games: Variant = accounts.get(p_account_id)
	if not games is Dictionary:
		return { }
	return games


## A failed write only means the unread count starts over later, so it is a warning.
static func _write(p_path: String, accounts: Dictionary) -> void:
	var temp_path := p_path + ".tmp"
	var file := FileAccess.open(temp_path, FileAccess.WRITE)
	if file == null:
		push_warning("Could not save which messages were seen.")
		return
	file.store_string(JSON.stringify({ "version": VERSION, "accounts": accounts }))
	var write_error := file.get_error()
	file.close()
	if write_error != OK or DirAccess.rename_absolute(temp_path, p_path) != OK:
		DirAccess.remove_absolute(temp_path)
		push_warning("Could not save which messages were seen.")
