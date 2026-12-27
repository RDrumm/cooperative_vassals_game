class_name MapView
extends Control
## Draws the map as hexes and lets the player pan, zoom and tap it. Ground is one mesh (a colour
## per hex vertex, rebuilt only when the view changes), so a 12-player map of about two thousand
## hexes is a few draw calls; details (terrain pictures, names, intel) are drawn only for the
## hexes on screen and only when they are big enough to read. Terrain: Forest, Hills, Mountains,
## River and Lake each have their own colour and picture. The capital is tinted gold; the market,
## every hold and every town are marked, and the viewer's own hold is outlined. Roads are dashed
## when damaged, a dark overlay (baked into the mesh) covers every space outside the view's vision,
## the seat's intel is on each space, one disc is drawn per unit the view contains (a raider is a
## horned diamond; fights, wounds, damaged spaces and stopped walkers are marked as `MapWarArt`
## draws them, #421), a badge marks each space the seat's own Builders are repairing (#451), the
## selected moving unit has a line along every hex it will cross, inside and outside vision
## (`RouteFinder`), an order not yet sent has a dashed line along the route it would give, idle
## bearers are dots in the own hold, lost ones grey dots in the same row, and travelling bearers are
## in the space they are in, labelled with where they are going. A lighter progress marker moves
## along the edge from the server clock; it is a testing aid switched off with `show_progress`.
##
## Input: a drag pans, the mouse wheel and a two-finger pinch zoom (a touchpad pinch too), and a tap
## (a press and release that did not drag) on a hex emits `space_tapped`, at any zoom. A mouse
## click (not a touch) on one of the viewer's own units' discs also names that unit. The map first
## opens centred on the seat's own hold. All the geometry comes from `MapCamera`, `MapLayout` and
## `MapMarkers`.

## `unit_id` is the own unit whose disc a mouse clicked, or "" (always "" for a touch).
signal space_tapped(space: String, unit_id: String)
## Sent while drawing, before the discs: what is drawn then lies under them and their health boxes.
signal under_units

const MARGIN := 4.0
## How many hexes show across the shorter side when a game opens.
const OPEN_HEXES_ACROSS := 9.0
## A press that moves farther than this many pixels is a drag, not a tap.
const DRAG_THRESHOLD := 10.0
const WHEEL_FACTOR := 1.15
## The hex size from which terrain pictures, markers' letters and names are drawn.
const DETAIL_MIN_SIZE := 14.0
const NAME_MIN_SIZE := 30.0
const BORDER_MIN_SIZE := 5.0
const DISC_RADIUS := 0.22
const PROGRESS_ALPHA := 0.4
## Where a travelling bearer and an idle one are drawn, in hex sizes from the hex's centre.
const BEARER_OFFSET := Vector2(0.55, -0.42)
## A travelling bearer's dot, in hex sizes, and the smallest it gets in pixels, so it can be seen on
## a phone when zoomed out.
const BEARER_RADIUS := 0.16
const BEARER_MIN_RADIUS := 5.0
const ROUTE_WIDTH := 3.0
## The preview's dash, in hex sizes, and its shortest and longest in pixels.
const PREVIEW_DASH := 0.25
const PREVIEW_DASH_MIN := 3.0
const PREVIEW_DASH_MAX := 10.0
## The bearer dots' row in the own hold: under the intel line and the health boxes of a second row
## of discs, near the hex's lower corner.
const IDLE_BEARER_Y := 0.86
const IDLE_BEARER_RADIUS := 0.055
const IDLE_BEARER_STEP := 0.16
## The intel line: its baseline, and in hex sizes its font size, the gap before the arrow and half
## the arrow's size. A pointy-topped hex narrows below 0.5, so these keep the line inside it.
const INTEL_BASELINE_Y := 0.74
const INTEL_FONT_SCALE := 0.25
const INTEL_ARROW_GAP := 0.04
const INTEL_ARROW_HALF := 0.08
const TERRAIN_COLORS: Dictionary[String, Color] = {
	"open": Color(0.56, 0.66, 0.42),
	"forest": Color(0.27, 0.46, 0.27),
	"hills": Color(0.68, 0.56, 0.34),
	"mountains": Color(0.5, 0.5, 0.54),
	"river": Color(0.3, 0.56, 0.82),
	"lake": Color(0.17, 0.34, 0.62),
}
const CAPITAL_TINT := Color(0.97, 0.85, 0.4)
const CAPITAL_TINT_AMOUNT := 0.4
const FOG_COLOR := Color(0.0, 0.0, 0.05)
const FOG_AMOUNT := 0.55
const BORDER_COLOR := Color(0.1, 0.1, 0.12, 0.8)
const ROAD_COLOR := Color(0.9, 0.85, 0.7)
const OWN_HOLD_COLOR := Color(1.0, 0.8, 0.2)
const DESTINATION_COLOR := Color(1.0, 1.0, 1.0)
const OWN_COLOR := Color(0.15, 0.45, 0.85)
const ALLY_COLOR := Color(0.15, 0.6, 0.25)
const OWN_BEARER_COLOR := Color(0.3, 0.8, 1.0)
const ALLY_BEARER_COLOR := Color(0.5, 1.0, 0.5)
const LOST_BEARER_COLOR := Color(0.62, 0.62, 0.64)
const INTEL_COLOR := Color(0.85, 0.85, 0.9)
const FULL_INTEL_COLOR := Color(1.0, 0.9, 0.2)

## Draws the progress marker along the road. On by default so the click-through shows speed.
var show_progress: bool = true
var view: GameView = null:
	set(value):
		view = value
		_rebuild()
		_frame()
var clock: ServerClock = null
## The order being put together, for the selection highlights; may be null.
var order: OrderDraft = null
## A space outlined because the player asked to see it (a loss notice); the next tap clears it.
var highlight_space: String = ""
var camera := MapCamera.new()
## The pixels at the bottom of the map that the order row covers (see `MapCamera.covered_bottom`).
var covered_bottom: float = 0.0:
	set(value):
		covered_bottom = value
		camera.covered_bottom = value
## Where the last tap was pressed, in pixels, for what lies over the map (#454).
var tapped_at := Vector2.ZERO
## The route of the selected unit, and the view and unit it was worked out for.
var _route: Array[String] = []
var _route_key: Array = []
## The route of the order not yet sent, and the view, unit and destination it was worked out for.
var _preview: Array[String] = []
var _preview_key: Array = []

var _ground: ArrayMesh = null
## What the meshes were built from, so a refresh that changed none of it builds nothing.
var _mesh_key: Array = []
var _borders: ArrayMesh = null
## The hex id of every space in the view that has one, with its unit centre, for culling.
var _hex_spaces: Array[String] = []
var _hex_centers := PackedVector2Array()
## The road parts to draw, each two unit points and whether it is undamaged, worked out once per
## view. A road across the edge of the vision is two parts, one in each hex.
var _road_starts := PackedVector2Array()
var _road_ends := PackedVector2Array()
var _road_solid: Array[bool] = []
## Whether each road part leads into or out of a damaged space (drawn broken and orange).
var _road_damaged: Array[bool] = []
## Whether each road part lies in a hex outside the vision (drawn dimmed, like the ground).
var _road_fogged: Array[bool] = []
## The market (kind 0), holds (1), owned towns (2) and unclaimed towns (3) as unit points, worked
## out once per view.
var _place_points := PackedVector2Array()
var _place_kinds := PackedInt32Array()
## Whether each place is outside the vision (drawn dimmed).
var _place_fogged: Array[bool] = []
var _place_names: Dictionary[String, String] = { }
var _place_name_fogged: Dictionary[String, bool] = { }
## The visible hexes for the camera state in `_visible_key`, so a still camera does no culling.
var _visible_cache := PackedInt32Array()
var _visible_key: Array = []
## The map the camera was last set up for: a changed map re-frames, a plain refresh does not.
var _framed_for := ""
var _pressed := false
var _press_at := Vector2.ZERO
## The press was Godot's emulation of a touch, so it is not precise enough to pick a disc.
var _press_emulated := false
var _dragging := false
var _touches: Dictionary[int, Vector2] = { }
## A second finger came down since the last press: the lift of the fingers is not a tap, whichever
## of the touch and the emulated mouse release arrives first.
var _pinched := false


func _process(_delta: float) -> void:
	queue_redraw()


func _notification(what: int) -> void:
	if what == NOTIFICATION_RESIZED:
		camera.set_area(map_area())
		_frame()


## The pixel rectangle the map is shown in.
func map_area() -> Rect2:
	var inner := (size - Vector2(MARGIN, MARGIN) * 2.0).max(Vector2.ZERO)
	return Rect2(Vector2(MARGIN, MARGIN), inner)


## The view's spaces as a signature, so an unchanged map is not framed again.
func _map_key() -> String:
	if view == null or view.spaces.is_empty():
		return ""
	return "%d|%s|%s" % [view.spaces.size(), view.spaces[0], view.spaces[-1]]


## Sets the camera up for a new map and opens it centred on the own hold. Does nothing while the
## area has no size yet (it runs again when the control is resized) or the map is the same.
func _frame() -> void:
	var key := _map_key()
	var area := map_area()
	if key.is_empty() or key == _framed_for or area.size.x <= 0.0 or area.size.y <= 0.0:
		return
	_framed_for = key
	var typed: Array[String] = []
	typed.assign(view.spaces)
	camera.setup(MapLayout.unit_bounds(typed), area)
	var hold := view.hold_of(view.seat)
	var target := camera.bounds.get_center()
	if MapLayout.has_space(hold):
		target = MapLayout.unit_center(MapLayout.hex_of(hold))
	camera.open_on(target, OPEN_HEXES_ACROSS)


## Puts `space` in the middle and outlines it until the next tap.
func show_space(space: String) -> void:
	highlight_space = space
	if camera.is_valid() and MapLayout.has_space(space):
		camera.center_on(MapLayout.unit_center(MapLayout.hex_of(space)))


## Puts the own hold back in the middle (keeping the zoom), as far as the map's limits allow.
func recentre_on_hold() -> void:
	var hold := view.hold_of(view.seat) if view != null else ""
	if camera.is_valid() and MapLayout.has_space(hold):
		camera.center_on(MapLayout.unit_center(MapLayout.hex_of(hold)))


func _gui_input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		_on_button(event as InputEventMouseButton)
	elif event is InputEventMouseMotion:
		_on_motion(event as InputEventMouseMotion)
	elif event is InputEventScreenTouch:
		_on_touch(event as InputEventScreenTouch)
	elif event is InputEventScreenDrag:
		_on_touch_drag(event as InputEventScreenDrag)
	elif event is InputEventMagnifyGesture:
		var magnify := event as InputEventMagnifyGesture
		camera.zoom_about(magnify.position, magnify.factor)
		accept_event()


func _on_button(press: InputEventMouseButton) -> void:
	if press.button_index == MOUSE_BUTTON_WHEEL_UP or press.button_index == MOUSE_BUTTON_WHEEL_DOWN:
		if press.pressed:
			var factor := WHEEL_FACTOR if press.button_index == MOUSE_BUTTON_WHEEL_UP else 1.0 / WHEEL_FACTOR
			camera.zoom_about(press.position, factor)
			accept_event()
		return
	if press.button_index != MOUSE_BUTTON_LEFT:
		return
	if press.pressed:
		# A new gesture starts: forget a pinch that ended before it.
		if _touches.is_empty():
			_pinched = false
		_pressed = true
		_dragging = false
		_press_at = press.position
		_press_emulated = press.device == InputEvent.DEVICE_ID_EMULATION
		return
	if not _pressed:
		return
	_pressed = false
	if _dragging or _pinched:
		_dragging = false
		return
	var space := MapLayout.space_at(_press_at, camera)
	if view != null and view.spaces.has(space):
		accept_event()
		highlight_space = ""
		var unit_id := "" if _press_emulated else own_unit_at(_press_at)
		tapped_at = _press_at
		space_tapped.emit(space, unit_id)


## The id of the own unit whose disc covers the pixel `point`, or "": an ally's, an enemy's and the
## "+N" disc name none, and neither does a moving unit's progress marker. Needs `view`.
func own_unit_at(point: Vector2) -> String:
	for marker in MapMarkers.for_view(view):
		if marker.faction != MapMarkers.Faction.OWN or marker.unit == null:
			continue
		if not MapLayout.has_space(marker.space):
			continue
		if point.distance_to(disc_center(marker, camera)) <= camera.hex_size * DISC_RADIUS:
			return marker.unit.id
	return ""


## The pixel centre of a marker's disc.
static func disc_center(marker: MapMarkers.Marker, on: MapCamera) -> Vector2:
	return MapLayout.center_of(marker.space, on) + marker.offset * on.hex_size


## A drag with the left button (or one finger, which arrives as the same) pans once it has moved
## past the threshold; a second finger turns it into a pinch instead.
func _on_motion(motion: InputEventMouseMotion) -> void:
	if not _pressed or _pinched or not (motion.button_mask & MOUSE_BUTTON_MASK_LEFT):
		return
	if not _dragging:
		if motion.position.distance_to(_press_at) < DRAG_THRESHOLD:
			return
		_dragging = true
		# Pan by what moved since the press, so the map does not jump by the threshold.
		camera.pan_by(motion.position - _press_at)
		accept_event()
		return
	camera.pan_by(motion.relative)
	accept_event()


func _on_touch(touch: InputEventScreenTouch) -> void:
	if touch.pressed:
		_touches[touch.index] = touch.position
		if _touches.size() >= 2:
			_pinched = true
	else:
		_touches.erase(touch.index)


## Two fingers: zoom by the change in their distance and pan with their midpoint.
func _on_touch_drag(drag: InputEventScreenDrag) -> void:
	if not _touches.has(drag.index):
		return
	var before := _touches.duplicate()
	_touches[drag.index] = drag.position
	if _touches.size() != 2:
		return
	var keys: Array = _touches.keys()
	var a: int = keys[0]
	var b: int = keys[1]
	var old_a: Vector2 = before[a]
	var old_b: Vector2 = before[b]
	var old_distance := old_a.distance_to(old_b)
	var distance := (_touches[a] as Vector2).distance_to(_touches[b])
	var old_mid := (old_a + old_b) / 2.0
	var mid := ((_touches[a] as Vector2) + (_touches[b] as Vector2)) / 2.0
	camera.pan_by(mid - old_mid)
	if old_distance > 0.0 and distance > 0.0:
		camera.zoom_about(mid, distance / old_distance)
	accept_event()


## Works out the road and place points in unit coordinates (they change with every view: roads
## are damaged and repaired), so drawing them each frame needs no parsing of ids.
func _rebuild_overlays() -> void:
	_road_starts = PackedVector2Array()
	_road_ends = PackedVector2Array()
	_road_solid = []
	_road_damaged = []
	_road_fogged = []
	_place_fogged = []
	_place_points = PackedVector2Array()
	_place_kinds = PackedInt32Array()
	_place_names = { }
	_place_name_fogged = { }
	_visible_key = []
	if view == null:
		return
	var seen: Dictionary[String, bool] = { }
	for space in view.vision:
		seen[space] = true
	for edge in view.edges:
		if edge.road_condition < 0.0:
			continue
		if not (MapLayout.has_space(edge.from_space) and MapLayout.has_space(edge.to_space)):
			continue
		var start := MapLayout.unit_center(MapLayout.hex_of(edge.from_space))
		var end := MapLayout.unit_center(MapLayout.hex_of(edge.to_space))
		var from_fogged := not seen.has(edge.from_space)
		var to_fogged := not seen.has(edge.to_space)
		var solid := edge.road_condition >= 100.0
		var broken := view.damaged.has(edge.from_space) or view.damaged.has(edge.to_space)
		if from_fogged == to_fogged:
			_add_road_part(start, end, solid, from_fogged, broken)
		else:
			# Two neighbouring hexes' border crosses the middle of the line between their centres.
			var border := (start + end) / 2.0
			_add_road_part(start, border, solid, from_fogged, broken)
			_add_road_part(border, end, solid, to_fogged, broken)
	_add_road_exits(seen)
	var spots: Array[Array] = [[view.market, 0]]
	for seat: int in view.holds:
		spots.append([view.holds[seat], 1])
	for space: String in view.towns:
		spots.append([space, 3 if view.towns[space] == GameView.UNCLAIMED else 2])
	for spot in spots:
		var space: String = spot[0]
		if view.spaces.has(space) and MapLayout.has_space(space):
			_place_points.append(MapLayout.unit_center(MapLayout.hex_of(space)))
			_place_kinds.append(spot[1])
			_place_fogged.append(not seen.has(space))
			var place_name := MapMarkers.place_name(view, space)
			if not place_name.is_empty():
				_place_names[space] = place_name
				_place_name_fogged[space] = not seen.has(space)


## Carries each road built to the edge of the map on to the edge itself, through the outer side
## most nearly straight ahead. A road that ends at a hold or town there stops at it.
func _add_road_exits(seen: Dictionary[String, bool]) -> void:
	var conditions: Dictionary[String, float] = { }
	for edge in view.edges:
		if edge.road_condition >= 0.0:
			conditions[edge.from_space + " " + edge.to_space] = edge.road_condition
			conditions[edge.to_space + " " + edge.from_space] = edge.road_condition
	for space in view.road_exits:
		var from := view.road_exits[space]
		if not conditions.has(from + " " + space):
			continue
		if not (MapLayout.has_space(space) and MapLayout.has_space(from)):
			continue
		if view.holds.values().has(space) or view.towns.has(space):
			continue
		var hex := MapLayout.hex_of(space)
		var center := MapLayout.unit_center(hex)
		var ahead := center - MapLayout.unit_center(MapLayout.hex_of(from))
		var exit := Vector2.ZERO
		for step in RouteFinder.DIRECTIONS:
			var outward := MapLayout.unit_center(step)
			if outward.dot(ahead) <= exit.dot(ahead):
				continue
			if not view.spaces.has(MapLayout.space_of_hex(hex + step)):
				exit = outward
		if exit != Vector2.ZERO:
			var solid := conditions[from + " " + space] >= 100.0
			var broken := view.damaged.has(from) or view.damaged.has(space)
			_add_road_part(center, center + exit / 2.0, solid, not seen.has(space), broken)


func _add_road_part(start: Vector2, end: Vector2, solid: bool, fogged: bool, broken: bool) -> void:
	_road_starts.append(start)
	_road_ends.append(end)
	_road_solid.append(solid)
	_road_damaged.append(broken)
	_road_fogged.append(fogged)


## Rebuilds the ground and border meshes from the view, unless the spaces, terrain, capital and
## vision are the ones they were built from (every refresh sends a new view, mostly unchanged).
func _rebuild() -> void:
	_rebuild_overlays()
	var key: Array = []
	if view != null:
		key = [view.spaces.hash(), hash(view.terrain), view.capital.hash(), view.vision.hash()]
	if not key.is_empty() and key == _mesh_key and _ground != null:
		return
	_mesh_key = key
	_hex_spaces = []
	_hex_centers = PackedVector2Array()
	_ground = null
	_borders = null
	if view == null:
		return
	var ground_points := PackedVector2Array()
	var ground_colors := PackedColorArray()
	var ground_indices := PackedInt32Array()
	var border_points := PackedVector2Array()
	var corners := MapLayout.unit_corners()
	var capital: Dictionary[String, bool] = { }
	for space in view.capital:
		capital[space] = true
	var fogged: Dictionary[String, bool] = { }
	for space in view.spaces:
		fogged[space] = true
	for space in view.vision:
		fogged.erase(space)
	for space in view.spaces:
		if not MapLayout.has_space(space):
			continue
		var center := MapLayout.unit_center(MapLayout.hex_of(space))
		_hex_spaces.append(space)
		_hex_centers.append(center)
		var color := ground_color(view.terrain.get(space, "open"), capital.has(space), fogged.has(space))
		var first := ground_points.size()
		for corner in corners:
			ground_points.append(center + corner)
			ground_colors.append(color)
		for step in 4:
			ground_indices.append_array([first, first + step + 1, first + step + 2])
		for index in 6:
			border_points.append(center + corners[index])
			border_points.append(center + corners[(index + 1) % 6])
	if ground_points.is_empty():
		return
	_ground = ArrayMesh.new()
	var arrays: Array = []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = ground_points
	arrays[Mesh.ARRAY_COLOR] = ground_colors
	arrays[Mesh.ARRAY_INDEX] = ground_indices
	_ground.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	_borders = ArrayMesh.new()
	var line_arrays: Array = []
	line_arrays.resize(Mesh.ARRAY_MAX)
	line_arrays[Mesh.ARRAY_VERTEX] = border_points
	_borders.add_surface_from_arrays(Mesh.PRIMITIVE_LINES, line_arrays)


## The colour a space's hex is filled with: its terrain (open for one the client does not know),
## tinted gold in the capital (except rivers) and darkened outside the viewer's vision.
static func ground_color(terrain: String, in_capital: bool, fogged: bool) -> Color:
	var color: Color = TERRAIN_COLORS.get(terrain, TERRAIN_COLORS["open"])
	if in_capital and terrain != "river":
		color = color.lerp(CAPITAL_TINT, CAPITAL_TINT_AMOUNT)
	return shade(color, fogged)


func _draw() -> void:
	if view == null or clock == null or not camera.is_valid():
		return
	var radius := camera.hex_size
	var server_ms := clock.now_ms(ServerClock.device_now_ms())
	var visible := _visible_indices()
	_draw_ground()
	_draw_roads(radius)
	_draw_damage(radius)
	_draw_places(radius)
	if radius >= DETAIL_MIN_SIZE:
		_draw_details(visible, radius, server_ms)
	_draw_own_hold(radius)
	_draw_fight_rings(radius)
	under_units.emit()
	_draw_units(camera, radius, server_ms)
	# After the rings and discs, so that neither covers a dot.
	_draw_idle_bearers(camera, radius)
	_draw_bearers(camera, radius, server_ms)
	_draw_lost_times(radius, server_ms)
	# After the discs and dots, so that none covers it.
	_draw_repairs(radius)
	# After the repair badges, so that a crowded hex's badge does not cover a stopped unit's mark.
	_draw_unit_pauses(radius)
	_draw_fight_badges(radius)
	if view.spaces.has(highlight_space):
		_draw_outline(highlight_space, BORDER_COLOR, maxf(7.0, radius * 0.2))
		_draw_outline(highlight_space, DESTINATION_COLOR, maxf(4.0, radius * 0.1))


## The indices (into `_hex_spaces`) of the hexes whose centre is on screen, with two hexes of slack.
## Worked out again only when the camera or the view changed.
func _visible_indices() -> PackedInt32Array:
	var key: Array = [camera.center, camera.hex_size, camera.area]
	if key == _visible_key:
		return _visible_cache
	_visible_key = key
	_visible_cache = PackedInt32Array()
	var rect := camera.visible_unit_rect().grow(2.0)
	for index in _hex_centers.size():
		if rect.has_point(_hex_centers[index]):
			_visible_cache.append(index)
	return _visible_cache


func _draw_ground() -> void:
	if _ground == null:
		return
	var radius := camera.hex_size
	draw_set_transform(camera.to_screen(Vector2.ZERO), 0.0, Vector2(radius, radius))
	draw_mesh(_ground, null)
	if radius >= BORDER_MIN_SIZE and _borders != null:
		draw_mesh(_borders, null, Transform2D.IDENTITY, BORDER_COLOR)
	draw_set_transform_matrix(Transform2D.IDENTITY)


func _draw_roads(radius: float) -> void:
	var width := maxf(1.5, radius * 0.1)
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	for index in _road_starts.size():
		var start := camera.to_screen(_road_starts[index])
		var end := camera.to_screen(_road_ends[index])
		if not rect.has_point(start) and not rect.has_point(end):
			continue
		var color := shade(ROAD_COLOR, _road_fogged[index])
		if _road_damaged[index]:
			var broad := maxf(3.0, radius * 0.18)
			var dash := broad * 1.1
			var dark := shade(MapWarArt.DAMAGE_DARK, _road_fogged[index])
			var orange := shade(MapWarArt.DAMAGE_COLOR, _road_fogged[index])
			draw_dashed_line(start, end, dark, broad + 2.0, dash)
			draw_dashed_line(start, end, orange, broad - 1.0, dash)
		elif _road_solid[index]:
			draw_line(start, end, color, width)
		else:
			draw_dashed_line(start, end, color, width, width * 1.5)


## The outline of every damaged space on screen.
func _draw_damage(radius: float) -> void:
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	for space in view.damaged:
		if not MapLayout.has_space(space):
			continue
		var center := MapLayout.center_of(space, camera)
		if rect.has_point(center):
			_draw_damaged_space(space, center, radius)


func _draw_damaged_space(space: String, center: Vector2, radius: float) -> void:
	var color := shade(MapWarArt.DAMAGE_COLOR, not view.vision.has(space))
	MapWarArt.damaged_space(self, MapLayout.corners(space, camera), center, radius, color)


## A badge on every space the seat's own Builders are repairing, at any zoom. Not dimmed outside the
## vision: the seat knows about its own repair either way.
func _draw_repairs(radius: float) -> void:
	for space in MapMarkers.repair_spaces(view):
		if view.spaces.has(space) and MapLayout.has_space(space):
			var discs := MapMarkers.disc_count(view, space)
			var at := MapLayout.center_of(space, camera) + MapWarArt.repair_offset(discs) * radius
			_draw_repair(space, at, MapWarArt.repair_size(radius, discs))


func _draw_repair(_space: String, at: Vector2, badge: float) -> void:
	MapWarArt.repair(self, at, badge)


func _draw_fight_rings(radius: float) -> void:
	for space in MapMarkers.fight_spaces(view):
		if MapLayout.has_space(space):
			_draw_fight_ring(space, radius)


func _draw_fight_ring(space: String, radius: float) -> void:
	MapWarArt.fight_ring(self, MapLayout.corners(space, camera), radius)


## Drawn last, so that no disc covers the badge.
func _draw_fight_badges(radius: float) -> void:
	for space in MapMarkers.fight_spaces(view):
		if MapLayout.has_space(space):
			var at := MapLayout.center_of(space, camera) + Vector2(0, -0.58) * radius
			MapWarArt.swords(self, at, radius)


## The time until each lost bearer is due back, under the own hold that shows its grey dot.
func _draw_lost_times(radius: float, server_ms: int) -> void:
	var hold := view.hold_of(view.seat)
	var text := MapMarkers.lost_bearer_text(view, server_ms)
	if radius >= DETAIL_MIN_SIZE and not text.is_empty() and view.spaces.has(hold):
		var dots_end := (IDLE_BEARER_Y + IDLE_BEARER_RADIUS) * radius
		var drop := Vector2(0, MapWarArt.lost_text_baseline(radius, dots_end))
		var below := MapLayout.center_of(hold, camera) + drop
		_draw_lost_text(below, text, radius)


## The market, every hold and every town that is on screen. Always drawn, since a 12-player map is
## mostly seen from far away and these are what to find on it. They are not darkened by fog:
## where a place is is public.
func _draw_places(radius: float) -> void:
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	for index in _place_points.size():
		var at := camera.to_screen(_place_points[index])
		if not rect.has_point(at):
			continue
		var fogged := _place_fogged[index]
		match _place_kinds[index]:
			0:
				MapPlaceArt.market(self, at, radius, fogged)
				if radius >= DETAIL_MIN_SIZE:
					var ink := shade(MapPlaceArt.HOLD_COLOR, fogged)
					_draw_text(at + Vector2(0, 0.14) * radius, "M", radius, ink)
			1:
				MapPlaceArt.hold(self, at, radius, fogged)
			2:
				MapPlaceArt.town(self, at, radius, MapPlaceArt.TOWN_COLOR, fogged)
			_:
				MapPlaceArt.town(self, at, radius, MapPlaceArt.UNCLAIMED_TOWN_COLOR, fogged)


## A colour as it looks outside the viewer's vision: darkened the way the ground under it is.
static func shade(color: Color, fogged: bool) -> Color:
	return color.lerp(FOG_COLOR, FOG_AMOUNT) if fogged else color


## The text over a hex at this hex size: the place's name for a hold, town, market or capital, else
## the hex id; "" while hexes are too small to read.
func name_label(space: String, radius: float) -> String:
	if radius < NAME_MIN_SIZE:
		return ""
	return _place_names.get(space, space)


## White, dimmed like the place itself when the place is outside the vision.
func name_color(space: String) -> Color:
	return shade(Color.WHITE, _place_name_fogged.get(space, false))


## Pictures for the terrain, names and intel of the hexes on screen.
func _draw_details(visible: PackedInt32Array, radius: float, server_ms: int) -> void:
	for index in visible:
		var space := _hex_spaces[index]
		var center := MapLayout.center_of(space, camera)
		MapTerrainArt.picture(self, view.terrain.get(space, "open"), center, radius)
		var label := name_label(space, radius)
		if not label.is_empty():
			_draw_text(center + Vector2(0, -0.6) * radius, label, radius, name_color(space))
	for entry in view.intel:
		if not MapLayout.has_space(entry.space):
			continue
		var text := MapMarkers.intel_text(entry, server_ms, view.server_time)
		if text.is_empty():
			continue
		var full := MapMarkers.intel_is_full(entry, server_ms, view.server_time)
		var color := FULL_INTEL_COLOR if full else INTEL_COLOR
		_draw_intel(MapLayout.center_of(entry.space, camera), radius, text, entry.rising, color)


## The own hold gets a bright outline, and the order's destination a white one.
func _draw_own_hold(radius: float) -> void:
	var own_hold := outlined_own_hold()
	if not own_hold.is_empty():
		_draw_outline(own_hold, OWN_HOLD_COLOR, maxf(2.0, radius * 0.08))
	if order != null and MapLayout.has_space(order.destination):
		_draw_outline(order.destination, DESTINATION_COLOR, maxf(2.5, radius * 0.1))


## The space that gets the own-hold outline: the seat's hold, or "" when the view does not contain
## it. Needs `view`.
func outlined_own_hold() -> String:
	var own_hold := view.hold_of(view.seat)
	if view.spaces.has(own_hold):
		return own_hold
	return ""


func _draw_outline(space: String, color: Color, width: float) -> void:
	var points := MapLayout.corners(space, camera)
	points.append(points[0])
	draw_polyline(points, color, width)


## The pixel centres of the bearer dots in the own hold: one for each own bearer waiting there, then
## one for each lost one, in a centred row. Empty when the view does not contain the hold. Needs
## `view`.
func idle_bearer_positions(on: MapCamera, radius: float) -> Array[Vector2]:
	var positions: Array[Vector2] = []
	var hold := view.hold_of(view.seat)
	if not view.spaces.has(hold):
		return positions
	var count := BearerSummary.at_hold_count(view) + MapMarkers.lost_bearers(view).size()
	var center := MapLayout.center_of(hold, on)
	for index in count:
		var x := (index - (count - 1) / 2.0) * IDLE_BEARER_STEP
		positions.append(center + Vector2(x, IDLE_BEARER_Y) * radius)
	return positions


func _draw_idle_bearers(on: MapCamera, radius: float) -> void:
	var positions := idle_bearer_positions(on, radius)
	var waiting := BearerSummary.at_hold_count(view)
	for index in positions.size():
		var color := OWN_BEARER_COLOR if index < waiting else LOST_BEARER_COLOR
		_draw_idle_bearer(positions[index], radius * IDLE_BEARER_RADIUS, color)


func _draw_idle_bearer(at: Vector2, dot: float, color: Color) -> void:
	draw_circle(at, dot, color)


## The pixel points of the selected unit's route: from its disc through the centre of each hex it
## will cross to its destination, whether the hex is in vision or not. Empty when no unit is
## selected or the selected one is not moving. Needs `view`.
func selected_route_points(on: MapCamera, radius: float) -> PackedVector2Array:
	var unit := order.selected(view) if order != null else null
	if unit == null:
		return PackedVector2Array()
	var key: Array = [view.get_instance_id(), unit.id]
	if key != _route_key:
		_route_key = key
		_route = RouteFinder.unit_route(view, unit)
	return _route_points(_route, unit, on, radius)


## The pixel points of the route the order not yet sent would give the selected unit: from its disc
## to the chosen destination. It is planned from the hex the unit is in (the one it is leaving,
## while it moves), as the server plans an order that arrives now, so for a moving unit it is an
## estimate.
## Empty without a unit and a destination, and when there is no hop to make. Needs `view`.
func preview_route_points(on: MapCamera, radius: float) -> PackedVector2Array:
	var unit := order.selected(view) if order != null else null
	if unit == null or order.destination.is_empty():
		return PackedVector2Array()
	var key: Array = [view.get_instance_id(), unit.id, order.destination]
	if key != _preview_key:
		_preview_key = key
		_preview = RouteFinder.fastest_path(view, unit.space, order.destination)
	return _route_points(_preview, unit, on, radius)


## The pixel points of a route that starts at a unit's disc and goes through the centre of each hex.
func _route_points(
		route: Array[String],
		unit: GameView.Unit,
		on: MapCamera,
		radius: float,
) -> PackedVector2Array:
	var points := PackedVector2Array()
	var offset := Vector2.ZERO
	for marker in MapMarkers.for_view(view):
		if marker.unit == unit:
			offset = marker.offset * radius
	for index in route.size():
		var space := route[index]
		if not MapLayout.has_space(space):
			break
		var center := MapLayout.center_of(space, on)
		points.append(center + offset if index == 0 else center)
	return points


## The route lines first, so they never cover a disc. The dashed preview goes over the solid line,
## which shows through its gaps where the two share hexes.
func _draw_units(on: MapCamera, radius: float, server_ms: int) -> void:
	var markers := MapMarkers.for_view(view)
	var route := selected_route_points(on, radius)
	if route.size() >= 2:
		# Outlined, so it reads on water as well as on land.
		_paint_line(route, BORDER_COLOR, ROUTE_WIDTH + 2.0)
		_paint_line(route, OWN_COLOR, ROUTE_WIDTH)
	var preview := preview_route_points(on, radius)
	if preview.size() >= 2:
		var dash := clampf(radius * PREVIEW_DASH, PREVIEW_DASH_MIN, PREVIEW_DASH_MAX)
		_paint_dashed_line(preview, BORDER_COLOR, ROUTE_WIDTH + 2.0, dash)
		_paint_dashed_line(preview, DESTINATION_COLOR, ROUTE_WIDTH, dash)
	for marker in markers:
		if marker.unit == null or marker.unit.travel == null or not show_progress:
			continue
		var travel := marker.unit.travel
		if travel.waiting:
			continue
		if not MapLayout.has_space(marker.space):
			continue
		var along := MapLayout.progress_position(travel, server_ms, on)
		_draw_progress_dot(
			along + marker.offset * radius,
			radius * DISC_RADIUS * 0.7,
			_faction_color(marker.faction),
		)
	for marker in markers:
		if not MapLayout.has_space(marker.space):
			continue
		var at := disc_center(marker, on)
		if marker.enemy != null:
			_draw_raider(at, radius)
		else:
			draw_circle(at, radius * DISC_RADIUS, _faction_color(marker.faction))
		if order != null and marker.unit != null and marker.unit.id == order.unit_id:
			draw_arc(at, radius * DISC_RADIUS + 2.0, 0.0, TAU, 32, DESTINATION_COLOR, 3.0)
		if radius >= DETAIL_MIN_SIZE:
			_draw_text(at + Vector2(0, 0.08) * radius, marker.label, radius * 0.75, Color.WHITE)
		if marker.unit == null:
			continue
		if MapMarkers.is_wounded(marker.unit):
			_draw_health(at, radius, marker.unit)


## The pause badge on the disc of every unit that a fight has stopped.
func _draw_unit_pauses(radius: float) -> void:
	for marker in MapMarkers.for_view(view):
		var unit := marker.unit
		if unit == null or unit.travel == null or not unit.travel.waiting:
			continue
		if MapLayout.has_space(marker.space):
			_draw_pause(disc_center(marker, camera) + Vector2(0.2, -0.2) * radius, radius)


## The faded dot that shows how far along its step a walker is.
func _draw_progress_dot(at: Vector2, dot: float, color: Color) -> void:
	draw_circle(at, dot, Color(color, PROGRESS_ALPHA))


func _draw_raider(at: Vector2, radius: float) -> void:
	MapWarArt.raider(self, at, radius * DISC_RADIUS * 1.35)


func _draw_health(at: Vector2, radius: float, unit: GameView.Unit) -> void:
	MapWarArt.health(self, at, radius, unit.health, unit.max_health)


func _draw_pause(at: Vector2, radius: float) -> void:
	MapWarArt.pause(self, at, radius)


## `draw_polyline` as a script method, so that a test can see the route line being drawn.
func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
	draw_polyline(points, color, width)


## The dashed lines of the preview, a segment at a time, also a script method for the tests.
func _paint_dashed_line(
		points: PackedVector2Array,
		color: Color,
		width: float,
		dash: float,
) -> void:
	for index in range(1, points.size()):
		draw_dashed_line(points[index - 1], points[index], color, width, dash)


## Whether a travelling bearer is drawn: only when both ends of its edge are hex ids.
static func draws_bearer(travel: GameView.Travel) -> bool:
	return MapLayout.has_space(travel.from_space) and MapLayout.has_space(travel.to_space)


## The label of a travelling bearer: where it is going.
static func bearer_label(travel: GameView.Travel) -> String:
	return "to %s" % travel.destination


static func bearer_radius(hex_size: float) -> float:
	return maxf(hex_size * BEARER_RADIUS, BEARER_MIN_RADIUS)


func _draw_bearers(on: MapCamera, radius: float, server_ms: int) -> void:
	for bearer in view.own_bearers:
		if bearer.travel != null and draws_bearer(bearer.travel):
			_draw_bearer(bearer.travel, server_ms, on, radius, OWN_BEARER_COLOR)
	for other in view.others:
		if draws_bearer(other.travel):
			_draw_bearer(other.travel, server_ms, on, radius, ALLY_BEARER_COLOR)


func _draw_bearer(
		travel: GameView.Travel,
		server_ms: int,
		on: MapCamera,
		radius: float,
		color: Color,
) -> void:
	var offset := BEARER_OFFSET * radius
	var point := MapLayout.bearer_space_position(travel, server_ms, on) + offset
	var dot := bearer_radius(radius)
	if show_progress and not travel.waiting:
		var along := MapLayout.progress_position(travel, server_ms, on) + offset
		_draw_progress_dot(along, dot, color)
	draw_circle(point, dot + 1.5, BORDER_COLOR)
	draw_circle(point, dot, color)
	var above := point + Vector2(0, -dot - 3.0)
	_draw_text(above, bearer_label(travel), radius * 0.8, color)
	if travel.waiting:
		_draw_pause(point + Vector2(dot, dot) * 0.8, radius)


func _faction_color(faction: MapMarkers.Faction) -> Color:
	match faction:
		MapMarkers.Faction.OWN:
			return OWN_COLOR
	return ALLY_COLOR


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


## The time under the lost dots, moved sideways as far as needed to stay on the map.
func _draw_lost_text(at: Vector2, text: String, radius: float) -> void:
	var font_size := MapWarArt.lost_text_size(radius)
	var font := ThemeDB.fallback_font
	var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var x := MapWarArt.text_center_inside(at.x, width, size.x)
	_draw_text_sized(Vector2(x, at.y), text, font_size, 3, Color(0.85, 0.85, 0.87))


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
