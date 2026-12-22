extends GutTest
## Covers `InboxSeen`, the record of which received messages the player has seen (#369):
## everything counts as unseen at first, marking seen lowers the count, and only new ids add to it.
## Saved on the device (#370): ids load back per account and game, a missing or unusable file counts
## everything as unseen, only ids are written, and games that are gone are pruned.

const PATH := "user://test_inbox_seen.json"


func before_each() -> void:
	DirAccess.remove_absolute(PATH)


func after_each() -> void:
	DirAccess.remove_absolute(PATH)
	DirAccess.remove_absolute(PATH + ".tmp")


func _messages(ids: Array[String]) -> Array[GameView.Message]:
	var list: Array[GameView.Message] = []
	for id in ids:
		list.append(_message(id))
	return list


func _write_file(text: String) -> void:
	var file := FileAccess.open(PATH, FileAccess.WRITE)
	file.store_string(text)
	file.close()


func _message(id: String) -> GameView.Message:
	var message := GameView.Message.new()
	message.id = id
	return message


## A fresh record counts every message as unseen, so messages present at first load are counted.
func test_everything_is_unseen_at_first() -> void:
	var seen := InboxSeen.new()
	var list: Array[GameView.Message] = [_message("a"), _message("b")]
	assert_eq(seen.unseen_count(list), 2)


## Marking messages seen removes them from the count; a message that arrives later still counts.
func test_marked_messages_stop_counting_but_new_ones_count() -> void:
	var seen := InboxSeen.new()
	var first: Array[GameView.Message] = [_message("a"), _message("b")]
	seen.mark_seen(first)
	assert_eq(seen.unseen_count(first), 0)
	var later: Array[GameView.Message] = [_message("a"), _message("b"), _message("c")]
	assert_eq(seen.unseen_count(later), 1)


## Ids marked seen are loaded back by a new record for the same account and game.
func test_seen_ids_are_saved_and_loaded_back() -> void:
	InboxSeen.new(PATH, "acc-1", "g1").mark_seen(_messages(["a", "b"]))
	var loaded := InboxSeen.new(PATH, "acc-1", "g1")
	assert_eq(loaded.unseen_count(_messages(["a", "b", "c"])), 1)


## With no file yet (a fresh install) everything counts as unseen.
func test_fresh_install_counts_everything_as_unseen() -> void:
	assert_eq(InboxSeen.new(PATH, "acc-1", "g1").unseen_count(_messages(["a", "b"])), 2)
	assert_false(FileAccess.file_exists(PATH), "reading writes nothing")


## Another account on the device, or another game, never sees these ids, and saving for one keeps
## the others.
func test_accounts_and_games_do_not_share_ids() -> void:
	InboxSeen.new(PATH, "acc-1", "g1").mark_seen(_messages(["a"]))
	assert_eq(InboxSeen.new(PATH, "acc-2", "g1").unseen_count(_messages(["a"])), 1)
	assert_eq(InboxSeen.new(PATH, "acc-1", "g2").unseen_count(_messages(["a"])), 1)
	InboxSeen.new(PATH, "acc-2", "g1").mark_seen(_messages(["b"]))
	InboxSeen.new(PATH, "acc-1", "g2").mark_seen(_messages(["c"]))
	assert_eq(InboxSeen.new(PATH, "acc-1", "g1").unseen_count(_messages(["a"])), 0)
	assert_eq(InboxSeen.new(PATH, "acc-2", "g1").unseen_count(_messages(["b"])), 0)


## A corrupt, old-format or wrongly shaped file counts everything as unseen, and the next save
## replaces it with a usable one.
func test_unusable_file_counts_everything_as_unseen(
		text: String = use_parameters(
			[
				"",
				"not json",
				"[\"a\"]",
				"{\"g1\": [\"a\"]}",
				"{\"version\": 0, \"accounts\": {\"acc-1\": {\"g1\": [\"a\"]}}}",
				"{\"version\": \"1\", \"accounts\": {\"acc-1\": {\"g1\": [\"a\"]}}}",
				"{\"version\": 1, \"accounts\": []}",
				"{\"version\": 1, \"accounts\": {\"acc-1\": []}}",
				"{\"version\": 1, \"accounts\": {\"acc-1\": {\"g1\": \"a\"}}}",
				"{\"version\": 1, \"accounts\": {\"acc-1\": {\"g1\": [1, null]}}}",
			],
		),
) -> void:
	_write_file(text)
	var seen := InboxSeen.new(PATH, "acc-1", "g1")
	assert_eq(seen.unseen_count(_messages(["a"])), 1)
	seen.mark_seen(_messages(["a"]))
	assert_eq(InboxSeen.new(PATH, "acc-1", "g1").unseen_count(_messages(["a"])), 0)


## The file holds message ids only, never what a message says.
func test_only_ids_are_written() -> void:
	var list := _messages(["a"])
	list[0].body = "secret plan"
	InboxSeen.new(PATH, "acc-1", "g1").mark_seen(list)
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(PATH))
	assert_eq_deep(data, { "version": 1.0, "accounts": { "acc-1": { "g1": ["a"] } } })


## Ids for a game that no longer exists are ignored and dropped; other accounts keep theirs.
func test_prune_drops_games_that_are_gone() -> void:
	InboxSeen.new(PATH, "acc-1", "g1").mark_seen(_messages(["a"]))
	InboxSeen.new(PATH, "acc-1", "gone").mark_seen(_messages(["b"]))
	InboxSeen.new(PATH, "acc-2", "gone").mark_seen(_messages(["c"]))
	var games: Array[String] = ["g1"]
	InboxSeen.prune(PATH, "acc-1", games)
	assert_eq(InboxSeen.new(PATH, "acc-1", "g1").unseen_count(_messages(["a"])), 0)
	assert_eq(InboxSeen.new(PATH, "acc-1", "gone").unseen_count(_messages(["b"])), 1)
	assert_eq(InboxSeen.new(PATH, "acc-2", "gone").unseen_count(_messages(["c"])), 0)
	assert_false(FileAccess.get_file_as_string(PATH).contains("\"b\""))


## Without a path (the game screen's default) nothing is written to the device.
func test_record_without_a_path_writes_nothing() -> void:
	var existed := FileAccess.file_exists(InboxSeen.DEFAULT_PATH)
	var seen := InboxSeen.new("", "acc-1", "g1")
	seen.mark_seen(_messages(["a"]))
	assert_eq(seen.unseen_count(_messages(["a"])), 0)
	assert_eq(FileAccess.file_exists(InboxSeen.DEFAULT_PATH), existed)


## Marking ids that are already seen writes nothing, so the file is not rewritten on every poll.
func test_saves_only_when_an_id_is_new() -> void:
	var seen := InboxSeen.new(PATH, "acc-1", "g1")
	seen.mark_seen(_messages(["a", "b"]))
	DirAccess.remove_absolute(PATH)
	seen.mark_seen(_messages(["a", "b"]))
	assert_false(FileAccess.file_exists(PATH), "nothing new, nothing written")
	seen.mark_seen(_messages(["a", "c"]))
	assert_true(FileAccess.file_exists(PATH), "a new id is saved")
