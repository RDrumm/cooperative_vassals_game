class_name InboxSeen
extends SeenIds
## Which received messages the player has seen, for the unread count on the collapsed inbox (#369).
## A message is seen once the message lists were on screen with it. The game screen opens with the
## inbox collapsed, so messages stay unseen until the player opens it; while the Seats panel stands
## in for the lists nothing is marked either. `SeenIds` keeps and saves the ids; never message text.

const DEFAULT_PATH := "user://seen_messages.json"


## Marks every message in `messages` as seen, and saves when any of them is new.
func mark_seen(messages: Array[GameView.Message]) -> void:
	var ids: Array[String] = []
	for message in messages:
		ids.append(message.id)
	add(ids)


## How many of `messages` were not marked seen yet.
func unseen_count(messages: Array[GameView.Message]) -> int:
	var count := 0
	for message in messages:
		if not has(message.id):
			count += 1
	return count
