class_name UpkeepSummary
extends HFlowContainer
## The next upkeep in the "Supply" view (#509): the time left to it and what the seat's units cost
## then. It counts down by itself between views. Empty when the game has no upkeep.

const NEXT_TEXT := "Next upkeep in %s:"
const NOTHING_TEXT := "Next upkeep in %s: nothing to pay"

var clock: ServerClock

var _upkeep := UpkeepState.new()
var _label: Label = null


func _init(p_clock: ServerClock) -> void:
	clock = p_clock
	size_flags_horizontal = Control.SIZE_EXPAND_FILL


## The words before the cost, at game time `now_ms`.
static func next_text(upkeep: UpkeepState, now_ms: int) -> String:
	var template := NOTHING_TEXT if upkeep.cost.is_empty() else NEXT_TEXT
	return template % ServerClock.format_left(upkeep.next_at - now_ms)


func show_view(view: GameView, now_ms: int) -> void:
	_upkeep = view.upkeep
	for child in get_children():
		remove_child(child)
		child.queue_free()
	_label = null
	if _upkeep.next_at < 0:
		return
	_label = Label.new()
	_label.text = next_text(_upkeep, now_ms)
	add_child(_label)
	for entry in _upkeep.cost:
		add_child(GoodIcons.amount_of(entry.good, entry.amount))


func _process(_delta: float) -> void:
	if visible and _label != null and clock.synced:
		_label.text = next_text(_upkeep, clock.now_ms(ServerClock.device_now_ms()))


func text() -> String:
	return "" if _label == null else _label.text
