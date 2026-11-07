class_name MapView
extends Control
## Draws the fixed map: spaces as nodes, edges as lines, the viewer's own hold highlighted, own
## bearers and allied bearers in vision drawn in the space they are in (the one they left until they
## arrive). A lighter progress marker moves along the edge from the server clock; it is a testing
## aid that can be switched off with `show_progress`. All the
## geometry comes from `MapLayout`; this node only draws.

const MARGIN := 40.0
const NODE_RADIUS := 10.0
const BEARER_RADIUS := 6.0
const PROGRESS_ALPHA := 0.4
const EDGE_COLOR := Color(0.55, 0.55, 0.6)
const NODE_COLOR := Color(0.8, 0.8, 0.85)
const OWN_HOLD_COLOR := Color(1.0, 0.8, 0.2)
const OWN_BEARER_COLOR := Color(0.3, 0.8, 1.0)
const ALLY_BEARER_COLOR := Color(0.5, 1.0, 0.5)

## Draws the progress marker along the road. On by default in Milestone 1 so the click-through
## shows speed.
var show_progress: bool = true
var view: GameView = null
var clock: ServerClock = null


func _process(_delta: float) -> void:
	queue_redraw()


func _draw() -> void:
	if view == null or clock == null:
		return
	var area := Rect2(Vector2(MARGIN, MARGIN), size - Vector2(MARGIN, MARGIN) * 2.0)
	for edge in view.edges:
		draw_line(
			MapLayout.to_pixels(MapLayout.position_of(edge.from_space), area),
			MapLayout.to_pixels(MapLayout.position_of(edge.to_space), area),
			EDGE_COLOR,
			3.0,
		)
	var own_hold := MapLayout.hold_for_seat(view.seat)
	var font := ThemeDB.fallback_font
	for space in view.spaces:
		var point := MapLayout.to_pixels(MapLayout.position_of(space), area)
		if space == own_hold:
			draw_circle(point, NODE_RADIUS + 6.0, OWN_HOLD_COLOR)
		draw_circle(point, NODE_RADIUS, NODE_COLOR)
		draw_string(font, point + Vector2(-16, 28), space, HORIZONTAL_ALIGNMENT_LEFT, -1, 14)
	var server_ms := clock.now_ms(ServerClock.device_now_ms())
	for bearer in view.own_bearers:
		if bearer.travel != null:
			_draw_bearer(bearer.travel, server_ms, area, OWN_BEARER_COLOR, "")
	for other in view.others:
		_draw_bearer(other.travel, server_ms, area, ALLY_BEARER_COLOR, "to %s" % other.travel.destination)


func _draw_bearer(
		travel: GameView.Travel,
		server_ms: int,
		area: Rect2,
		color: Color,
		label: String,
) -> void:
	var point := MapLayout.to_pixels(MapLayout.bearer_space_position(travel, server_ms), area)
	if show_progress:
		var progress_point := MapLayout.to_pixels(MapLayout.bearer_position(travel, server_ms), area)
		draw_circle(progress_point, BEARER_RADIUS, Color(color, PROGRESS_ALPHA))
	draw_circle(point, BEARER_RADIUS, color)
	if not label.is_empty():
		var font := ThemeDB.fallback_font
		var at := point + Vector2(-14, -12)
		draw_string(font, at, label, HORIZONTAL_ALIGNMENT_LEFT, -1, 12, color)
