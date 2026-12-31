class_name UpkeepDesk
extends RefCounted
## What the game screen shows of the seat's upkeep (#509): a mark on the "Supply" button while the
## supply alone does not cover the next one, and in that view, above the goods, the warning in red
## and the `UpkeepSummary`. The warning says only what the view says of the seat's own supply and
## Wagons, so it never hints at a raider.

const SHORT_TEXT := "Next upkeep: the supply lacks %s."
const ARRIVING_TEXT := " Wagons due in time bring %s."
## Follows whatever else the button says.
const MARK := " (!)"

var warning := PanelContainer.new()
var summary: UpkeepSummary

var _label := Label.new()
var _button: Button
var _supply: SupplyPanel
var _marked := false


## `button` opens and closes `supply`; the warning and the summary go above it and follow it.
func _init(button: Button, supply: SupplyPanel, clock: ServerClock) -> void:
	_button = button
	_supply = supply
	warning.visible = false
	warning.theme_type_variation = GameTheme.WARNING
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.theme_type_variation = GameTheme.WARNING_LABEL
	warning.add_child(_label)
	summary = UpkeepSummary.new(clock)
	var at := supply.get_index()
	for part: Control in [warning, summary]:
		supply.add_sibling(part)
		supply.get_parent().move_child(part, at)
		at += 1
	supply.visibility_changed.connect(_follow_supply)
	_follow_supply()


## The warning for `upkeep`, or "" when the supply covers it.
static func warning_text(upkeep: UpkeepState) -> String:
	if upkeep.short.is_empty():
		return ""
	var text := SHORT_TEXT % _amounts(upkeep.short)
	if not upkeep.arriving.is_empty():
		text += ARRIVING_TEXT % _amounts(upkeep.arriving)
	return text


func show_view(view: GameView, now_ms: int) -> void:
	_show_warning(warning_text(view.upkeep))
	summary.show_view(view, now_ms)


## Takes the mark and the warning away, for a screen that may show no more of the game.
func clear() -> void:
	_show_warning("")


## The warning as the player can open it, or "" when there is none.
func warning_shown() -> String:
	return _label.text


func _show_warning(text: String) -> void:
	_label.text = text
	var mark := not text.is_empty()
	if mark != _marked:
		_marked = mark
		_button.text = _button.text + MARK if mark else _button.text.trim_suffix(MARK)
	_follow_supply()


func _follow_supply() -> void:
	warning.visible = _supply.visible and not _label.text.is_empty()
	summary.visible = _supply.visible


## "1 Gold, 3 Food".
static func _amounts(entries: Array[GameView.Cargo]) -> String:
	var parts: PackedStringArray = []
	for entry in entries:
		parts.append("%d %s" % [entry.amount, SupplyPanel.good_name(entry.good)])
	return ", ".join(parts)
