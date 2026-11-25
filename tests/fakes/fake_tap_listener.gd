class_name FakeTapListener
extends RefCounted
## Records the game ids a `PushService` asks to open.

var game_ids: Array[String] = []

func on_inbox(game_id: String) -> void:
	game_ids.append(game_id)
