class_name BuildingStrip
extends PanelContainer
## What a tap shows over the map about buildings (#506): for a space that could take one, what it
## would cost and make, with the button that adds it to the build queue once the route is drawn; for
## an own site, what has arrived and (while the server sends it) how far it is, with "Remove"; for
## an own building, what it makes and when its next Wagon leaves, with no button (#587); for an
## outer town reserved for the seat, what claiming it costs, the button that sends the supply Wagon
## (#505). It only shows what it is given and reports what the player pressed; `BuildDesk` sends it.

signal build_pressed(space: String, kind: String)
signal remove_pressed(space: String)
signal send_pressed(space: String)
signal close_pressed

const BUILD_TEXT := "Build %s"
const REMOVE_TEXT := "Remove"
const DAMAGED_TEXT := "Damaged: it makes less until repaired."
const STOPPED_TEXT := "Fully damaged: it makes nothing until repaired."
const LOADING_TEXT := "%s: finding the route..."
const ROUTE_TEXT := "Dashed on the map: white, materials from your hold; yellow, goods to town."
const NO_TOWN_TEXT := "No town in reach: its goods would go nowhere."
const UNSEEN_TEXT := "Progress: out of sight."
const NOT_THERE_TEXT := "Your Builder has not arrived."
const CLAIM_TITLE := "Claim %s"
const SEND_TEXT := "Send Wagon"
const CARRIES_TEXT := "A supply Wagon takes it from your hold; the town is yours when it arrives."
const ON_ITS_WAY_TEXT := "Your Wagon is on its way."
const CLAIM_ROUTE_TEXT := "Dashed on the map: the Wagon's way from your hold."

## The space shown, or "" while closed.
var space: String = ""
## "offer" for a space that could be built on, "own" for a site or building, "claim" for an outer
## town to claim.
var mode: String = ""
## The preview shown in an offer; null while it is asked for or when it was refused.
var preview: BuildPreview = null
## The preview shown for a town to claim; null while it is asked for or when it was refused.
var claim: ClaimPreview = null

var _kind := ""
## The name of the town being claimed (#457).
var _town := ""
var _box: VBoxContainer
var _action: Button
var _close: Button
var _text := ""
var _busy := false
## Whether the own thing shown is a finished building, which gets no button.
var _built := false
## The view at which `claim.on_its_way` was true; later views speak for themselves.
var _told_in: GameView = null
## Whether the claim shown has no Wagon on its way.
var _offers_send := false


func _init() -> void:
	visible = false
	mouse_force_pass_scroll_events = false
	# The action sits under the words, well away from the cross.
	var column := VBoxContainer.new()
	add_child(column)
	var row := HBoxContainer.new()
	column.add_child(row)
	_box = VBoxContainer.new()
	_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(_box)
	_close = Button.new()
	_close.text = "✕"
	_close.size_flags_vertical = Control.SIZE_SHRINK_BEGIN
	_close.pressed.connect(func() -> void: close_pressed.emit())
	row.add_child(TouchLayout.touch_sized(_close))
	_action = Button.new()
	_action.size_flags_horizontal = Control.SIZE_SHRINK_BEGIN
	_action.pressed.connect(_on_action)
	column.add_child(TouchLayout.touch_sized(_action))
	# A touchpad pinch is not stopped by the mouse filter.
	gui_input.connect(
		func(event: InputEvent) -> void:
			if event is InputEventGesture:
				accept_event()
	)


## Opens for a building of `kind` on `at` while its preview is asked for.
func show_offer(at: String, kind: String) -> void:
	_open(at, "offer", kind)
	_show([LOADING_TEXT % _title(kind)])


## Fills the offer with what the server said, and offers to build.
func show_preview(view: GameView, found: BuildPreview) -> void:
	preview = found
	var lines: Array = [
		_title(_kind),
		["Costs", found.cost],
		["Makes", found.makes],
	]
	if found.town.is_empty():
		lines.append(NO_TOWN_TEXT)
	else:
		lines.append("Goods go to %s." % MapMarkers.space_label(view, found.town))
	lines.append(ROUTE_TEXT)
	_show(lines)


## Opens for the outer town on `at` while its claim is asked for.
func show_claim_offer(view: GameView, at: String) -> void:
	_open(at, "claim", "")
	_town = view.town_names[at]
	_show([LOADING_TEXT % (CLAIM_TITLE % _town)])


## Fills the claim with what the server said, and offers to send the Wagon unless one is on its way.
func show_claim(view: GameView, found: ClaimPreview) -> void:
	claim = found
	_told_in = view if found.on_its_way else null
	refresh(view, 0)


## The server took the Wagon; `view` is the one seen as the send returned, which need not show it.
func mark_sent(view: GameView) -> void:
	if mode == "claim" and claim != null:
		_told_in = view
		refresh(view, 0)


## Says why the server will not have it there.
func show_refusal(message: String) -> void:
	_show([CLAIM_TITLE % _town if mode == "claim" else _title(_kind), message])


## Opens for the own site or building on `at`; closes when the view has none there.
func show_own(view: GameView, at: String, now_ms: int) -> void:
	_open(at, "own", "")
	refresh(view, now_ms)


## Brings it up to date with `view` at game time `now_ms`. An offer closes once the view shows that
## nothing can be asked for there any more.
func refresh(view: GameView, now_ms: int) -> void:
	if space.is_empty():
		return
	if mode == "offer":
		if BuildingState.offer_for(view, space) != _kind:
			close()
		return
	if mode == "claim":
		if not view.is_claimable(space):
			close()
		elif claim != null:
			_show(claim_lines(_town, claim, _on_its_way(view)))
		return
	var building := view.buildings.own_on(space)
	if building == null:
		close()
		return
	_kind = building.kind
	_built = building.built
	_show(own_lines(building, now_ms, DamageState.own_place(view, space)))


## The way the claim's Wagon would go, while one can be sent; empty once one is on its way, which
## shows only what is left of its way, through its own popup.
func claim_route() -> Array[String]:
	var route: Array[String] = []
	if claim != null and _offers_send:
		route = claim.route
	return route


## What is said about a town that can be claimed: texts, and `[heading, goods]` pairs.
static func claim_lines(town: String, found: ClaimPreview, on_its_way: bool) -> Array:
	var lines: Array = [CLAIM_TITLE % town, ["Costs", found.cost]]
	if on_its_way:
		lines.append(ON_ITS_WAY_TEXT)
	else:
		lines.append_array([CARRIES_TEXT, CLAIM_ROUTE_TEXT])
	return lines


## What is said about an own site or building: texts, and `[heading, goods]` pairs. `damage` is the
## building's (#507), or null; a fully damaged one makes nothing and sends no Wagon.
static func own_lines(
		building: BuildingState.Own,
		now_ms: int,
		damage: DamageState.Place = null,
) -> Array:
	var name := BuildingState.kind_name(building.kind)
	if building.built:
		if damage != null and damage.is_stopped():
			return ["Your %s" % name, STOPPED_TEXT]
		var lines: Array = ["Your %s" % name, ["Makes", building.makes]]
		if damage != null:
			lines.insert(1, DAMAGED_TEXT)
		if building.next_wagon_at >= 0:
			lines.append("Next Wagon in %s" % ServerClock.format_left(building.next_wagon_at - now_ms))
		return lines
	var site: Array = ["Your %s site" % name]
	var parts: PackedStringArray = []
	for wanted in building.cost:
		var there := 0
		for entry in building.arrived:
			if entry.good == wanted.good:
				there = entry.amount
		parts.append("%s %d of %d" % [SupplyPanel.good_name(wanted.good), there, wanted.amount])
	site.append("Arrived: %s" % ", ".join(parts))
	if not building.on_map:
		site.append(NOT_THERE_TEXT)
	site.append(progress_text(building.progress, now_ms))
	return site


## "Built 30%, materials allow 60%, finished in 2 h"; a site out of vision says so.
static func progress_text(progress: BuildingState.Progress, now_ms: int) -> String:
	if progress == null or progress.total_ms <= 0:
		return UNSEEN_TEXT
	var text := "Built %d%%" % (progress.done_at(now_ms) * 100 / progress.total_ms)
	if progress.cap_ms < progress.total_ms:
		text += ", materials allow %d%%" % (progress.cap_ms * 100 / progress.total_ms)
	if progress.finishes_at >= 0:
		text += ", finished in %s" % ServerClock.format_left(progress.finishes_at - now_ms)
	return text


## While a command is on its way no other can be given.
func set_busy(busy: bool) -> void:
	_busy = busy
	_action.disabled = busy


func close() -> void:
	space = ""
	mode = ""
	_kind = ""
	_text = ""
	preview = null
	claim = null
	_told_in = null
	visible = false


## What the strip says, goods in words.
func text() -> String:
	return _text


func action_button() -> Button:
	return _action


func close_button() -> Button:
	return _close


func _open(at: String, shown: String, kind: String) -> void:
	space = at
	mode = shown
	_kind = kind
	preview = null
	claim = null
	_told_in = null
	_text = ""
	visible = true


static func _title(kind: String) -> String:
	var name := BuildingState.kind_name(kind)
	return name.left(1).to_upper() + name.substr(1)


func _on_its_way(view: GameView) -> bool:
	_offers_send = not (view.has_own_wagon_to(space) or view == _told_in)
	return not _offers_send


## Rewrites the lines when they changed, so that a count-down does not rebuild them every frame.
func _show(lines: Array) -> void:
	_action.theme_type_variation = &"" if mode == "own" else GameTheme.MAIN_BUTTON
	if mode == "claim":
		_action.visible = claim != null and _offers_send
		_action.text = SEND_TEXT
	else:
		_action.visible = (mode == "own" and not _built) or preview != null
		_action.text = REMOVE_TEXT if mode == "own" else BUILD_TEXT % BuildingState.kind_name(_kind)
	_action.disabled = _busy
	var words: PackedStringArray = []
	for line: Variant in lines:
		if line is Array:
			var pair: Array = line
			var goods: Array[GameView.Cargo] = pair[1]
			words.append("%s %s" % [pair[0], SupplyPanel.cargo_text(goods)])
		else:
			words.append(str(line))
	var text_now := "\n".join(words)
	if text_now == _text:
		return
	_text = text_now
	for child in _box.get_children():
		_box.remove_child(child)
		child.queue_free()
	for line: Variant in lines:
		if line is Array:
			var pair: Array = line
			var goods: Array[GameView.Cargo] = pair[1]
			var row := HFlowContainer.new()
			row.add_child(_label(str(pair[0]), false))
			for entry in goods:
				row.add_child(GoodIcons.amount_of(entry.good, entry.amount))
			_box.add_child(row)
		else:
			_box.add_child(_label(str(line), true))


static func _label(line_text: String, wraps: bool) -> Label:
	var label := Label.new()
	label.text = line_text
	# In a flow row a wrapping label would shrink to one letter a line.
	if wraps:
		label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	return label


func _on_action() -> void:
	if mode == "own":
		remove_pressed.emit(space)
	elif mode == "claim":
		if claim != null and _offers_send:
			send_pressed.emit(space)
	elif preview != null:
		build_pressed.emit(space, _kind)
