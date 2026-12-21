class_name InboxSeen
extends RefCounted
## Which received messages the player has seen, for the unread count on the collapsed inbox (#369).
## A message is seen once it was on screen while the inbox was expanded; messages already there when
## the game screen opens count as unseen. The ids live in memory only, so the game screen forgets
## them when it closes. This class is the only place that stores them.
## Remove when: the designer decides where seen ids are kept (device file or server) and this is
## replaced by that store (#369).

var _seen: Dictionary = { }


## Marks every message in `messages` as seen.
func mark_seen(messages: Array[GameView.Message]) -> void:
	for message in messages:
		_seen[message.id] = true


## How many of `messages` were not marked seen yet.
func unseen_count(messages: Array[GameView.Message]) -> int:
	var count := 0
	for message in messages:
		if not _seen.has(message.id):
			count += 1
	return count
