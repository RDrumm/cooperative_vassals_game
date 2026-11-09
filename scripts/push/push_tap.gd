class_name PushTap
extends RefCounted
## Reads the data a tapped notification carries. The server puts only `type` and `game_id` in it
## (`docs/push.md`); anything else, or a value of the wrong shape, is ignored, so a tap can only
## ever open the game inbox for a game id that looks like one.

const TYPE_MESSAGE_RECEIVED := "message_received"
const GAME_ID_PATTERN := (
	"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


## The game id to open for tap data of a received message, or "" for anything else.
static func game_id_from(data: Dictionary) -> String:
	if data.get("type") != TYPE_MESSAGE_RECEIVED:
		return ""
	var game_id: Variant = data.get("game_id")
	if not game_id is String:
		return ""
	var text: String = game_id
	var pattern := RegEx.create_from_string(GAME_ID_PATTERN)
	if pattern.search(text) == null:
		return ""
	return text
