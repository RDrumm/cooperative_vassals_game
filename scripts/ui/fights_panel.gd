class_name FightsPanel
extends VBoxContainer
## The game screen's "Fights" view (#417): the seat's past fights, the newest first, each a button
## with where, how long ago and how it ended. Pressing one shows or hides its hourly rounds. It only
## shows what it is given; the game screen asks the server when the view is opened.

const LOADING_TEXT := "Loading past fights..."
const EMPTY_TEXT := "No past fights."

var _log: FightLog
var _view: GameView
## The ids of the fights whose rounds are showing.
var _open: Dictionary[String, bool] = { }


## `now_ms` is the game time the fight's age is counted from.
static func summary_text(view: GameView, fight: FightLog.Fight, now_ms: int) -> String:
	return "%s, %s\nRaiders destroyed: %d. Your Soldiers lost: %d, wounded: %d." % [
		_place(view, fight.space),
		ServerClock.format_ago(fight.ended_at, now_ms),
		fight.raiders_destroyed,
		fight.soldiers_lost,
		fight.soldiers_wounded,
	]


## `seat` is the viewer's own.
static func round_text(seat: int, fought: FightLog.Round) -> String:
	var text := "%s: your Soldiers rolling: %d, hits: %d." % [
		ServerClock.format_game_time(fought.at),
		fought.soldiers,
		fought.hits,
	]
	if fought.struck_seat < 0:
		text += " The raider missed."
	elif fought.struck_seat == seat:
		text += " The raider hit your Soldier, which %s." % _fate(fought)
	else:
		var owner_name := GameEntry.seat_label(fought.struck_seat)
		text += " The raider hit %s's Soldier, which %s." % [owner_name, _fate(fought)]
	if fought.raider_destroyed:
		text += " The raider was destroyed."
	return "%s\n%s" % [text, fought.modifiers.text()]


static func _fate(fought: FightLog.Round) -> String:
	return "fell" if fought.struck_destroyed else "was wounded"


## The space's place name as the viewer sees it, or its id; the id too before any view has arrived.
static func _place(view: GameView, space: String) -> String:
	return space if view == null else MapMarkers.space_label(view, space)


func show_loading() -> void:
	_show_note(LOADING_TEXT)


func show_error(text: String) -> void:
	_show_note(text)


## Shows the list; `view` (which may be null) names the places.
func show_log(fight_log: FightLog, view: GameView) -> void:
	_log = fight_log
	_view = view
	_rebuild()


func _show_note(text: String) -> void:
	_log = null
	_clear()
	_add_label(text)


func _rebuild() -> void:
	_clear()
	if _log.fights.is_empty():
		_add_label(EMPTY_TEXT)
		return
	for fight in _log.fights:
		var button := Button.new()
		button.theme_type_variation = GameTheme.LIST_BUTTON
		button.text = summary_text(_view, fight, _log.server_time)
		button.alignment = HORIZONTAL_ALIGNMENT_LEFT
		button.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		button.pressed.connect(_toggle.bind(fight.id))
		# Lets a drag that starts on a button reach the scroll.
		button.mouse_filter = Control.MOUSE_FILTER_PASS
		add_child(TouchLayout.touch_sized(button))
		if not _open.has(fight.id):
			continue
		for fought in fight.rounds:
			_add_label(round_text(_log.seat, fought))


func _toggle(fight_id: String) -> void:
	if not _open.erase(fight_id):
		_open[fight_id] = true
	_rebuild()


func _clear() -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()


func _add_label(text: String) -> void:
	var label := Label.new()
	label.text = text
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(label)
