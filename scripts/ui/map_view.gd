class_name MapView
extends Control
## Draws the map as hexes: terrain, roads (dashed when damaged), a dark overlay on every space
## outside the view's vision, the viewer's own hold outlined, the seat's intel on each space, one
## disc per unit the view contains with a line to a moving unit's destination, idle bearers as dots
## in the own hold, and travelling bearers in the space they are in (the one they left until they
## arrive). A lighter progress marker moves along the edge from the server clock for moving bearers
## and units; it is a testing aid that can be switched off with `show_progress`. A tap on a hex
## emits `space_tapped`. All the geometry comes from `MapLayout` and `MapMarkers`; this node only
## draws and reads taps.

signal space_tapped(space: String)

const MARGIN := 4.0
const DISC_RADIUS := 0.22
const PROGRESS_ALPHA := 0.4
## Where a travelling bearer and an idle one are drawn, in hex sizes from the hex's centre.
const BEARER_OFFSET := Vector2(0.55, -0.42)
const IDLE_BEARER_Y := 0.48
const IDLE_BEARER_RADIUS := 0.055
const IDLE_BEARER_STEP := 0.16
## The intel line: its baseline, and in hex sizes its font size, the gap before the arrow and half
## the arrow's size. A pointy-topped hex narrows below 0.5, so these keep the line inside it.
const INTEL_BASELINE_Y := 0.74
const INTEL_FONT_SCALE := 0.25
const INTEL_ARROW_GAP := 0.04
const INTEL_ARROW_HALF := 0.08
const OPEN_COLOR := Color(0.56, 0.66, 0.42)
const ROUGH_COLOR := Color(0.42, 0.31, 0.2)
const FOG_COLOR := Color(0.0, 0.0, 0.05, 0.55)
const BORDER_COLOR := Color(0.1, 0.1, 0.12)
const ROAD_COLOR := Color(0.9, 0.85, 0.7)
const OWN_HOLD_COLOR := Color(1.0, 0.8, 0.2)
const DESTINATION_COLOR := Color(1.0, 1.0, 1.0)
const OWN_COLOR := Color(0.15, 0.45, 0.85)
const ALLY_COLOR := Color(0.15, 0.6, 0.25)
const ENEMY_COLOR := Color(0.8, 0.15, 0.12)
const OWN_BEARER_COLOR := Color(0.3, 0.8, 1.0)
const ALLY_BEARER_COLOR := Color(0.5, 1.0, 0.5)
const INTEL_COLOR := Color(0.85, 0.85, 0.9)
const FULL_INTEL_COLOR := Color(1.0, 0.9, 0.2)

## Draws the progress marker along the road. On by default so the click-through shows speed.
var show_progress: bool = true
var view: GameView = null
var clock: ServerClock = null
## The order being put together, for the selection highlights; may be null.
var order: OrderDraft = null


func _process(_delta: float) -> void:
	queue_redraw()


## A press on a hex of a space in the view. A touch arrives as a left mouse press.
func _gui_input(event: InputEvent) -> void:
	var press: InputEventMouseButton = event as InputEventMouseButton
	if press == null or not press.pressed or press.button_index != MOUSE_BUTTON_LEFT:
		return
	var space := MapLayout.space_at(press.position, map_area())
	if view != null and view.spaces.has(space):
		accept_event()
		space_tapped.emit(space)


## The pixel rectangle the map is fitted into.
func map_area() -> Rect2:
	return Rect2(Vector2(MARGIN, MARGIN), size - Vector2(MARGIN, MARGIN) * 2.0)


func _draw() -> void:
	if view == null or clock == null:
		return
	var area := map_area()
	var radius := MapLayout.hex_size(area)
	if radius <= 0.0:
		return
	var server_ms := clock.now_ms(ServerClock.device_now_ms())
	_draw_ground(area, radius)
	_draw_outlines(area)
	_draw_texts(area, radius, server_ms)
	_draw_idle_bearers(area, radius)
	_draw_units(area, radius, server_ms)
	_draw_bearers(area, radius, server_ms)


## Terrain, then roads, then fog over both.
func _draw_ground(area: Rect2, radius: float) -> void:
	for space in view.spaces:
		if MapLayout.has_space(space):
			# The server now names rough ground "forest" or "hills", which this draws as open.
			# Remove when: #335
			var fill := ROUGH_COLOR if view.terrain.get(space) == "rough" else OPEN_COLOR
			draw_colored_polygon(MapLayout.corners(space, area), fill)
	var width := maxf(2.0, radius * 0.1)
	for edge in view.edges:
		if edge.road_condition < 0.0:
			continue
		if not (MapLayout.has_space(edge.from_space) and MapLayout.has_space(edge.to_space)):
			continue
		var start := MapLayout.center_of(edge.from_space, area)
		var end := MapLayout.center_of(edge.to_space, area)
		if edge.road_condition < 100.0:
			draw_dashed_line(start, end, ROAD_COLOR, width, width * 1.5)
		else:
			draw_line(start, end, ROAD_COLOR, width)
	for space in view.spaces:
		if MapLayout.has_space(space) and not view.vision.has(space):
			draw_colored_polygon(MapLayout.corners(space, area), FOG_COLOR)


## The space that gets the own-hold outline: the seat's hold, or "" when the view does not contain
## it. Needs `view`.
func outlined_own_hold() -> String:
	var own_hold := MapLayout.hold_for_seat(view.seat)
	if view.spaces.has(own_hold):
		return own_hold
	return ""


func _draw_outlines(area: Rect2) -> void:
	for space in view.spaces:
		if MapLayout.has_space(space):
			_draw_outline(space, area, BORDER_COLOR, 1.5)
	var own_hold := outlined_own_hold()
	if not own_hold.is_empty():
		_draw_outline(own_hold, area, OWN_HOLD_COLOR, 3.0)
	if order != null and MapLayout.has_space(order.destination):
		_draw_outline(order.destination, area, DESTINATION_COLOR, 4.0)


func _draw_outline(space: String, area: Rect2, color: Color, width: float) -> void:
	var points := MapLayout.corners(space, area)
	points.append(points[0])
	draw_polyline(points, color, width)


## Each space's name, "rough" on rough ground and the seat's intel.
func _draw_texts(area: Rect2, radius: float, server_ms: int) -> void:
	for space in view.spaces:
		if not MapLayout.has_space(space):
			continue
		var center := MapLayout.center_of(space, area)
		_draw_text(center + Vector2(0, -0.6) * radius, space, radius, Color.WHITE)
		if view.terrain.get(space) == "rough":
			_draw_text(center + Vector2(0, -0.34) * radius, "rough", radius, Color.WHITE)
	for entry in view.intel:
		if not MapLayout.has_space(entry.space):
			continue
		var text := MapMarkers.intel_text(entry, server_ms, view.server_time)
		if text.is_empty():
			continue
		var full := MapMarkers.intel_is_full(entry, server_ms, view.server_time)
		var color := FULL_INTEL_COLOR if full else INTEL_COLOR
		var center := MapLayout.center_of(entry.space, area)
		_draw_intel(center, radius, text, entry.rising, color)


## The pixel centres of the idle bearer dots: one in the own hold for each own bearer waiting there,
## in a centred row. Empty when the view does not contain the hold. Needs `view`.
func idle_bearer_positions(area: Rect2, radius: float) -> Array[Vector2]:
	var positions: Array[Vector2] = []
	var hold := MapLayout.hold_for_seat(view.seat)
	if not view.spaces.has(hold):
		return positions
	var count := BearerSummary.at_hold_count(view)
	var center := MapLayout.center_of(hold, area)
	for index in count:
		var x := (index - (count - 1) / 2.0) * IDLE_BEARER_STEP
		positions.append(center + Vector2(x, IDLE_BEARER_Y) * radius)
	return positions


func _draw_idle_bearers(area: Rect2, radius: float) -> void:
	for at in idle_bearer_positions(area, radius):
		draw_circle(at, radius * IDLE_BEARER_RADIUS, OWN_BEARER_COLOR)


## Destination lines first, so no line covers a disc.
func _draw_units(area: Rect2, radius: float, server_ms: int) -> void:
	var markers := MapMarkers.for_view(view)
	for marker in markers:
		if marker.unit == null or marker.unit.travel == null:
			continue
		var travel := marker.unit.travel
		if not (MapLayout.has_space(marker.space) and MapLayout.has_space(travel.destination)):
			continue
		var color := _faction_color(marker.faction)
		var start := MapLayout.center_of(marker.space, area) + marker.offset * radius
		draw_line(start, MapLayout.center_of(travel.destination, area), color, 2.0)
		if show_progress:
			var along := MapLayout.progress_position(travel, server_ms, area)
			draw_circle(
				along + marker.offset * radius,
				radius * DISC_RADIUS * 0.7,
				Color(color, PROGRESS_ALPHA),
			)
	for marker in markers:
		if not MapLayout.has_space(marker.space):
			continue
		var at := MapLayout.center_of(marker.space, area) + marker.offset * radius
		draw_circle(at, radius * DISC_RADIUS, _faction_color(marker.faction))
		if order != null and marker.unit != null and marker.unit.id == order.unit_id:
			draw_arc(at, radius * DISC_RADIUS + 2.0, 0.0, TAU, 32, DESTINATION_COLOR, 3.0)
		_draw_text(at + Vector2(0, 0.08) * radius, marker.label, radius * 0.75, Color.WHITE)


## Whether a travelling bearer is drawn: only when the client knows both hexes of its edge. On a
## generated map it knows none, so nothing is drawn.
## Remove when: #335
static func draws_bearer(travel: GameView.Travel) -> bool:
	return MapLayout.has_space(travel.from_space) and MapLayout.has_space(travel.to_space)


func _draw_bearers(area: Rect2, radius: float, server_ms: int) -> void:
	for bearer in view.own_bearers:
		if bearer.travel != null and draws_bearer(bearer.travel):
			_draw_bearer(bearer.travel, server_ms, area, radius, OWN_BEARER_COLOR, "")
	for other in view.others:
		if not draws_bearer(other.travel):
			continue
		var label := "to %s" % other.travel.destination
		_draw_bearer(other.travel, server_ms, area, radius, ALLY_BEARER_COLOR, label)


func _draw_bearer(
		travel: GameView.Travel,
		server_ms: int,
		area: Rect2,
		radius: float,
		color: Color,
		label: String,
) -> void:
	var offset := BEARER_OFFSET * radius
	var point := MapLayout.bearer_space_position(travel, server_ms, area) + offset
	if show_progress:
		var along := MapLayout.progress_position(travel, server_ms, area) + offset
		draw_circle(along, radius * 0.1, Color(color, PROGRESS_ALPHA))
	draw_circle(point, radius * 0.1, color)
	if not label.is_empty():
		_draw_text(point + Vector2(0, -0.16) * radius, label, radius * 0.8, color)


func _faction_color(faction: MapMarkers.Faction) -> Color:
	match faction:
		MapMarkers.Faction.OWN:
			return OWN_COLOR
		MapMarkers.Faction.ALLY:
			return ALLY_COLOR
	return ENEMY_COLOR


## Where the intel text and its arrow go in a hex of size `radius`, relative to its centre:
## `font_size`, `text_at` (the middle of the text's baseline), `arrow_at` (the arrow's centre) and
## `bounds` (the box around both). The two together are centred, and the font shrinks with the hex
## and has no minimum, so the box stays inside the hex at any size.
static func intel_layout(radius: float, text: String) -> Dictionary:
	var font := ThemeDB.fallback_font
	var font_size := clampi(floori(radius * INTEL_FONT_SCALE), 1, 18)
	var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var half := radius * INTEL_ARROW_HALF
	var gap := radius * INTEL_ARROW_GAP
	var left := -(width + gap + half * 2.0) / 2.0
	var baseline := radius * INTEL_BASELINE_Y
	# Digits and "%" stand on the baseline and are about three quarters of the font size tall.
	var top := baseline - maxf(font_size * 0.75, half * 2.0)
	return {
		"font_size": font_size,
		"text_at": Vector2(left + width / 2.0, baseline),
		"arrow_at": Vector2(left + width + gap + half, baseline - half),
		"bounds": Rect2(left, top, -left * 2.0, baseline - top),
	}


func _draw_intel(center: Vector2, radius: float, text: String, up: bool, color: Color) -> void:
	var layout := intel_layout(radius, text)
	var text_at: Vector2 = layout["text_at"]
	var arrow_at: Vector2 = layout["arrow_at"]
	var font_size: int = layout["font_size"]
	_draw_text_sized(center + text_at, text, font_size, mini(3, font_size / 3), color)
	_draw_arrow(center + arrow_at, radius * INTEL_ARROW_HALF, up, color)


## A small triangle pointing up (intel rising) or down (draining).
func _draw_arrow(center: Vector2, half: float, up: bool, color: Color) -> void:
	var tip := Vector2(0, -half if up else half)
	var side := Vector2(half, 0)
	var points := PackedVector2Array([center + tip, center - tip + side, center - tip - side])
	draw_colored_polygon(points, color)


## Text centred on `at.x` with its baseline at `at.y`, sized for a hex of size `radius`.
func _draw_text(at: Vector2, text: String, radius: float, color: Color) -> void:
	_draw_text_sized(at, text, clampi(roundi(radius * 0.26), 8, 18), 3, color)


## Text outlined so it reads on any ground.
func _draw_text_sized(
		at: Vector2,
		text: String,
		font_size: int,
		outline_size: int,
		color: Color,
) -> void:
	var font := ThemeDB.fallback_font
	var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var start := at - Vector2(width / 2.0, 0.0)
	var outline := Color(0, 0, 0, 0.85)
	if outline_size > 0:
		var left := HORIZONTAL_ALIGNMENT_LEFT
		draw_string_outline(font, start, text, left, -1, font_size, outline_size, outline)
	draw_string(font, start, text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size, color)
