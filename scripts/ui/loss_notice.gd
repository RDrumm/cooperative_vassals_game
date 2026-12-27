class_name LossNotice
extends PanelContainer
## The amber strip over the top of the map that tells the player of a lost Soldier or Builder
## (#421) or bearer (#444): what, the space and the game time of the newest loss not yet seen, with
## how many are waiting, "Show" and a cross. A bearer the player could not see die names no space and
## has no "Show". It only reports presses; "Show" makes the game
## screen move the map and the cross makes it mark the loss seen. A loss stays until the cross is
## pressed, also over a restart (`SeenIds`).

signal show_pressed(loss: GameView.Loss)
signal dismiss_pressed(loss: GameView.Loss)

const BACKGROUND := Color(0.5, 0.28, 0.05)
const KIND_TEXTS: Dictionary[String, String] = {
	"soldier": "Soldier",
	"builder": "Builder",
	"bearer": "Bearer",
}

var _label: Label
var _show: Button
var _dismiss: Button
var _loss: GameView.Loss = null


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	var style := StyleBoxFlat.new()
	style.bg_color = BACKGROUND
	style.set_content_margin_all(8)
	add_theme_stylebox_override("panel", style)
	var row := HBoxContainer.new()
	add_child(row)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_label.add_theme_color_override("font_color", Color.WHITE)
	row.add_child(_label)
	_show = Button.new()
	_show.text = "Show"
	_show.pressed.connect(func() -> void: show_pressed.emit(_loss))
	row.add_child(TouchLayout.touch_sized(_show))
	_dismiss = Button.new()
	_dismiss.text = "✕"
	_dismiss.pressed.connect(func() -> void: dismiss_pressed.emit(_loss))
	row.add_child(TouchLayout.touch_sized(_dismiss))
	# A touchpad pinch is not stopped by the mouse filter.
	gui_input.connect(
		func(event: InputEvent) -> void:
			if event is InputEventGesture:
				accept_event()
	)


## The losses of `view` not yet in `seen`, newest first (the view lists the oldest first).
static func unseen(view: GameView, seen: SeenIds) -> Array[GameView.Loss]:
	var found: Array[GameView.Loss] = []
	for loss in view.losses:
		if not seen.has(loss.unit_id):
			found.push_front(loss)
	return found


static func notice_text(view: GameView, loss: GameView.Loss, waiting: int) -> String:
	var unit: String = KIND_TEXTS.get(loss.kind, loss.kind.capitalize())
	var place := "" if loss.space.is_empty() else " at " + MapMarkers.space_label(view, loss.space)
	var text := "%s lost%s\ngame time %s" % [unit, place, ServerClock.format_game_time(loss.lost_at)]
	return text if waiting <= 1 else "%s  (1 of %d)" % [text, waiting]


## Shows the newest unseen loss, or hides the strip when there is none.
func show_view(view: GameView, seen: SeenIds) -> void:
	var losses := unseen(view, seen)
	visible = not losses.is_empty()
	_loss = null if losses.is_empty() else losses[0]
	_show.visible = _loss != null and not _loss.space.is_empty()
	_label.text = "" if _loss == null else notice_text(view, _loss, losses.size())


func text() -> String:
	return _label.text


func show_button() -> Button:
	return _show


func dismiss_button() -> Button:
	return _dismiss
