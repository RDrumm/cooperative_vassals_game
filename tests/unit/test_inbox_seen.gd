extends GutTest
## Covers `InboxSeen`, the in-memory record of which received messages the player has seen (#369):
## everything counts as unseen at first, marking seen lowers the count, and only new ids add to it.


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
