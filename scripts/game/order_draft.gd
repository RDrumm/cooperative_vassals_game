class_name OrderDraft
extends RefCounted
## The order being put together on the map: first a unit of the viewer's own, then a destination,
## then a confirm. Tapping a hex with an own unit selects the first one there, or the one whose disc
## a mouse clicked; the next tapped hex is the destination, and tapping again changes it. The unit's
## own space means "stop". Nothing is sent from here.

var unit_id: String = ""
var destination: String = ""
## True while the order is on its way to the server; taps and Cancel do nothing then.
var sending: bool = false


## The viewer's own units that are in `space`, in the view's order.
static func own_units_in(view: GameView, space: String) -> Array[GameView.Unit]:
	var found: Array[GameView.Unit] = []
	for unit in view.own_units:
		if unit.space == space:
			found.append(unit)
	return found


## The name of an own unit in the order row: its kind, numbered when the same space holds more than
## one of that kind.
static func unit_name(view: GameView, unit: GameView.Unit) -> String:
	var same: Array[String] = []
	for other in own_units_in(view, unit.space):
		if other.kind == unit.kind:
			same.append(other.id)
	var label := MapMarkers.kind_name(unit.kind)
	if same.size() > 1:
		return "%s %d" % [label, same.find(unit.id) + 1]
	return label


func is_selecting() -> bool:
	return not unit_id.is_empty()


## The selected unit as the view has it now, or null.
func selected(view: GameView) -> GameView.Unit:
	if view == null:
		return null
	for unit in view.own_units:
		if unit.id == unit_id:
			return unit
	return null


## A tap on a space of the map. `clicked_unit` is the own unit a mouse clicked there, or "". It
## only matters while nothing is selected: a destination is always the space.
func tap(view: GameView, space: String, clicked_unit: String = "") -> void:
	if sending or view == null or space.is_empty():
		return
	if is_selecting():
		destination = space
		return
	var here := own_units_in(view, space)
	if here.is_empty():
		return
	unit_id = here[0].id
	for unit in here:
		if unit.id == clicked_unit:
			unit_id = clicked_unit


## Selects another unit and forgets the destination.
func choose(p_unit_id: String) -> void:
	if sending:
		return
	unit_id = p_unit_id
	destination = ""


func cancel() -> void:
	if sending:
		return
	clear()


## Forgets the selection, also after a send.
func clear() -> void:
	unit_id = ""
	destination = ""
	sending = false


## Drops the selection when a new view no longer has the unit. A send under way is left alone.
func sync(view: GameView) -> void:
	if is_selecting() and not sending and selected(view) == null:
		clear()


func can_send(view: GameView) -> bool:
	return not sending and not destination.is_empty() and selected(view) != null


## The question or instruction for the order row, or "" when nothing is selected. Before a
## destination is chosen it also says how the unit is (#421); `server_ms` times a repair, and is the
## view's own time when left out.
func prompt(view: GameView, server_ms: int = -1) -> String:
	var unit := selected(view)
	if unit == null:
		return ""
	var label := unit_name(view, unit)
	if destination.is_empty():
		var now := server_ms if server_ms >= 0 else view.server_time
		var condition := condition_text(view, unit, now)
		var here := MapMarkers.space_label(view, unit.space)
		if condition.is_empty():
			return "%s at %s: tap a destination" % [label, here]
		var ask := "Tap where to go after the fight" if unit.fighting else "Tap a destination"
		return "%s at %s: %s.\n%s" % [label, here, condition, ask]
	if destination == unit.space:
		return "Stop %s at %s?" % [label, MapMarkers.space_label(view, unit.space)]
	var later := " after the fight" if unit.fighting else ""
	return "Send %s to %s%s?" % [label, MapMarkers.space_label(view, destination), later]


## What is special about an own unit right now: fighting, wounded, repairing or stopped by a
## fight; "" when nothing is.
static func condition_text(view: GameView, unit: GameView.Unit, server_ms: int) -> String:
	if unit.fighting or MapMarkers.is_wounded(unit):
		var state := "fighting" if unit.fighting else "wounded"
		return "%s. Health %d of %d, not patrolling" % [state, unit.health, unit.max_health]
	if unit.travel != null and unit.travel.waiting:
		return "stopped by a fight"
	if not unit.repair_space.is_empty():
		var left := ServerClock.format_game_time(unit.repair_done_at - server_ms)
		return "repairing %s, %s left" % [MapMarkers.space_label(view, unit.repair_space), left]
	return ""
