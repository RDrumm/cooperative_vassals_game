class_name LossNotice
extends PanelContainer
## The amber strip over the top of the map that tells the player of a lost Soldier or Builder
## (#421), bearer (#444) or Wagon (#503), or of goods a raid took from a town or build site (#507):
## what, the space, what a Wagon carried or a raid took, and the game time of the newest loss not
## yet seen, with how many are waiting, "Show" and a cross. A bearer, Builder or Wagon the player
## could not see die names no space and has no "Show". It only reports presses; "Show" makes the
## game screen move the map and the cross makes it mark the loss seen. A loss stays until the cross
## is pressed, also over a restart (`SeenIds`). A Soldier or Scout disbanded for its upkeep (#509)
## says so, with the goods that ran short.

signal show_pressed(loss: GameView.Loss)
signal dismiss_pressed(loss: GameView.Loss)

const KIND_TEXTS: Dictionary[String, String] = {
	"soldier": "Soldier",
	"scout": "Scout",
	"builder": "Builder",
	"bearer": "Bearer",
	"wagon": "Wagon",
}

var _label: Label
var _show: Button
var _dismiss: Button
var _loss: GameView.Loss = null


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	theme_type_variation = GameTheme.NOTICE
	var row := HBoxContainer.new()
	add_child(row)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_label.theme_type_variation = GameTheme.WARNING_LABEL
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
	var when := ServerClock.format_game_time(loss.lost_at)
	if loss.kind == "raid":
		# A town's space is named by the town's name already.
		var target := MapMarkers.space_label(view, loss.space)
		if loss.robbed_from == "site":
			target = "your build site" + place
		var took := SupplyPanel.cargo_text(loss.cargo)
		var raid := "Raid on %s\ntook %s\ngame time %s" % [target, took, when]
		return raid if waiting <= 1 else "%s  (1 of %d)" % [raid, waiting]
	var carried := ""
	if not loss.cargo.is_empty():
		carried = "\nwith " + SupplyPanel.cargo_text(loss.cargo)
	var text := "%s lost%s%s\ngame time %s" % [unit, place, carried, when]
	if not loss.missing.is_empty():
		var why := "not enough %s for upkeep" % missing_text(loss)
		text = "%s disbanded%s\n%s\ngame time %s" % [unit, place, why, when]
	return text if waiting <= 1 else "%s  (1 of %d)" % [text, waiting]


## "Gold and Food", the goods a disbanded unit's upkeep lacked.
static func missing_text(loss: GameView.Loss) -> String:
	var names: PackedStringArray = []
	for good in loss.missing:
		names.append(SupplyPanel.good_name(good))
	return " and ".join(names)


## Shows the newest unseen loss, or hides the strip when there is none.
func show_view(view: GameView, seen: SeenIds) -> void:
	var losses := unseen(view, seen)
	visible = not losses.is_empty()
	_loss = null if losses.is_empty() else losses[0]
	_show.visible = _loss != null and not _loss.space.is_empty()
	_label.text = "" if _loss == null else notice_text(view, _loss, losses.size())


## The loss the strip is about, or null while it is hidden.
func shown() -> GameView.Loss:
	return _loss


func text() -> String:
	return _label.text


func show_button() -> Button:
	return _show


func dismiss_button() -> Button:
	return _dismiss
