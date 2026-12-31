class_name UpkeepDesk
extends RefCounted
## What the game screen shows of the seat's upkeep (#509): a warning strip under the status lines
## whenever the supply alone does not cover the next one, with any panel open or none, and the
## `UpkeepSummary` above the goods of the "Supply" view. The warning says only what the view says
## of the seat's own supply and Wagons, so it never hints at a raider.

const SHORT_TEXT := "Next upkeep: the supply lacks %s."
const ARRIVING_TEXT := " Wagons due in time bring %s."

var warning := PanelContainer.new()
var summary: UpkeepSummary

var _label := Label.new()


## Puts the warning after `below` and the summary above `supply`, with which it opens and closes.
func _init(below: Control, supply: SupplyPanel, clock: ServerClock) -> void:
	warning.visible = false
	warning.theme_type_variation = GameTheme.WARNING
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.theme_type_variation = GameTheme.WARNING_LABEL
	warning.add_child(_label)
	below.add_sibling(warning)
	var panel := UpkeepSummary.new(clock)
	summary = panel
	panel.visible = supply.visible
	supply.add_sibling(panel)
	supply.get_parent().move_child(panel, supply.get_index())
	supply.visibility_changed.connect(func() -> void: panel.visible = supply.visible)


## The warning for `upkeep`, or "" when the supply covers it.
static func warning_text(upkeep: UpkeepState) -> String:
	if upkeep.short.is_empty():
		return ""
	var text := SHORT_TEXT % _amounts(upkeep.short)
	if not upkeep.arriving.is_empty():
		text += ARRIVING_TEXT % _amounts(upkeep.arriving)
	return text


func show_view(view: GameView, now_ms: int) -> void:
	_label.text = warning_text(view.upkeep)
	warning.visible = not _label.text.is_empty()
	summary.show_view(view, now_ms)


func warning_shown() -> String:
	return _label.text if warning.visible else ""


## "1 Gold, 3 Food".
static func _amounts(entries: Array[GameView.Cargo]) -> String:
	var parts: PackedStringArray = []
	for entry in entries:
		parts.append("%d %s" % [entry.amount, SupplyPanel.good_name(entry.good)])
	return ", ".join(parts)
