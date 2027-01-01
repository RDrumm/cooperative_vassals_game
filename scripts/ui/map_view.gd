class_name MapView
extends Control
## Draws the map in the pixel style (#391) and lets the player pan, zoom and tap it. The ground
## (terrain, roads, hex edges and the dark over what is outside the vision) is `MapGround`'s
## picture, which lies under this control; the holds, towns, units and raiders are `MapSprites`.
## Names and intel are drawn only for the hexes on screen and only when they are big enough to read.
## Everything of a player is in that player's colour (`GamePalette`); another seat's units and
## walkers also carry its number, and an unclaimed town the reserved seat's (#505); claimed towns
## and finished buildings carry none (#589). Fights, wounds, damaged spaces and stopped walkers are
## marked as `MapWarArt` draws them (#421), and a badge marks the own Builders' repairs (#451). The
## selected moving unit has a line along every hex it will cross, inside and outside vision
## (`RouteFinder`), and so has each Wagon the open `WagonInfo` shows (#549). An order not yet sent
## has a white dashed line along the route it would give. The lines of what is moving are in its
## player's colour and start where it is, so only what is left of the way shows (#586). Idle bearers
## are dots in the own hold, lost ones rings in the same row, and travelling bearers are letters in
## the space they are in, labelled with where they are going, as are Wagons, drawn as carts (#503).
## A lighter progress marker moves along
## the edge from the server clock; it is a testing aid switched off with `show_progress`.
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
## The hex size from which markers' letters and the intel are drawn.
const DETAIL_MIN_SIZE := 14.0
const NAME_MIN_SIZE := 30.0
## The smallest writing on the map, in UI units (a phone's dp).
const TEXT_MIN_SIZE := 10
## How far from the middle of a unit's picture a click picks it even beside the picture.
const DISC_RADIUS := 0.22
const SELECTED_RADIUS := 0.46
## Where a unit's label goes, in hex sizes from the middle of its picture: beside its feet.
const UNIT_LABEL_OFFSET := Vector2(-0.24, 0.36)
const PROGRESS_ALPHA := 0.4
## Where a travelling bearer and an idle one are drawn, in hex sizes from the hex's centre.
const BEARER_OFFSET := Vector2(0.55, -0.42)
## A travelling bearer's dot, in hex sizes, and the smallest it gets in pixels, so it can be seen on
## a phone when zoomed out.
const BEARER_RADIUS := 0.16
const BEARER_MIN_RADIUS := 5.0
## Where a Wagon is drawn, in hex sizes from the hex's centre: opposite the travelling bearers.
const WAGON_OFFSET := Vector2(-0.52, -0.36)
## The smallest a Wagon's picture gets, in screen pixels to a pixel of it, so it can be found on a
## phone when zoomed out.
const WAGON_MIN_PIXEL := 1.0
const ROUTE_WIDTH := 3.0
## Where a town's seat number stands, in hex sizes from the hex's centre: its lower right.
const TOWN_NUMBER_OFFSET := Vector2(0.45, 0.52)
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
var ground := MapGround.new()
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
## The open Wagon popup, and the routes worked out for its Wagons in this view, by id and space.
var _wagon_info: WagonInfo = null
var _wagon_routes: Dictionary[String, Array] = { }

## The hex id of every space in the view that has one, with its unit centre, for culling.
var _hex_spaces: Array[String] = []
var _hex_centers := PackedVector2Array()
## The market (kind 0), holds (1), owned towns (2) and unclaimed towns (3) as unit points, worked
## out once per view.
var _place_points := PackedVector2Array()
var _place_pictures: Array[MapSprites.Picture] = []
## Whether each place is outside the vision (drawn dimmed).
var _place_fogged: Array[bool] = []
var _place_names: Dictionary[String, String] = { }
var _place_name_fogged: Dictionary[String, bool] = { }
## The unclaimed towns' reserved seat numbers, by space.
var _town_numbers: Dictionary[String, int] = { }
## The deposits as unit points, their pictures and whether each is outside the vision.
var _deposit_points := PackedVector2Array()
var _deposit_pictures: Array[MapSprites.Picture] = []
var _deposit_fogged: Array[bool] = []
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


func _init() -> void:
	texture_filter = TEXTURE_FILTER_NEAREST_WITH_MIPMAPS
	clip_contents = true
	add_child(ground)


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


## The id of the own unit whose picture covers the pixel `point` in its hex, the nearest one where
## pictures overlap, or "": an ally's, an enemy's and the "+N" name none, and neither does a moving
## unit's progress marker. Needs `view`.
func own_unit_at(point: Vector2) -> String:
	var space := MapLayout.space_at(point, camera)
	var nearest := INF
	var found := ""
	for marker in MapMarkers.for_view(view):
		if marker.space != space:
			continue
		var offset := point - disc_center(marker, camera)
		if offset.length() < nearest and _marker_covers(marker, offset):
			nearest = offset.length()
			var is_own := marker.faction == MapMarkers.Faction.OWN and marker.unit != null
			found = marker.unit.id if is_own else ""
	return found


## Whether a marker is under a click at `offset` from its middle: on its picture or close by.
func _marker_covers(marker: MapMarkers.Marker, offset: Vector2) -> bool:
	if offset.length() <= camera.hex_size * DISC_RADIUS:
		return true
	var picture := _marker_picture(marker)
	return picture != null and picture.covers(offset, MapGround.art_pixel(camera.hex_size))


## The picture a unit or raider is drawn with; null for a "+N".
static func _marker_picture(marker: MapMarkers.Marker) -> MapSprites.Picture:
	if marker.builder_seat >= 0:
		return MapSprites.unit("builder", marker.builder_seat)
	if marker.enemy != null:
		return MapSprites.raider()
	return MapSprites.unit(marker.unit.kind, marker.unit.seat) if marker.unit != null else null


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


## Works out the places in unit coordinates, so drawing them each frame needs no parsing of ids.
func _rebuild_places() -> void:
	_place_fogged = []
	_place_points = PackedVector2Array()
	_place_pictures = []
	_place_names = { }
	_place_name_fogged = { }
	_town_numbers = { }
	if view == null:
		return
	var spots: Array[Array] = [[view.market, MapSprites.market()]]
	for seat: int in view.holds:
		spots.append([view.holds[seat], MapSprites.hold(seat)])
	for space: String in view.towns:
		spots.append([space, MapSprites.town(view.towns[space])])
	for spot in spots:
		var space: String = spot[0]
		if view.spaces.has(space) and MapLayout.has_space(space):
			var fogged := not view.vision.has(space)
			_place_points.append(MapLayout.unit_center(MapLayout.hex_of(space)))
			_place_pictures.append(spot[1] as MapSprites.Picture)
			_place_fogged.append(fogged)
			var place_name := MapMarkers.place_name(view, space)
			if not place_name.is_empty():
				_place_names[space] = place_name
				_place_name_fogged[space] = fogged
			if view.towns.has(space) and MapMarkers.town_number(view, space) >= 0:
				_town_numbers[space] = MapMarkers.town_number(view, space)


func _rebuild_deposits() -> void:
	_deposit_points = PackedVector2Array()
	_deposit_pictures = []
	_deposit_fogged = []
	if view == null:
		return
	for space: String in view.deposits:
		if view.spaces.has(space) and MapLayout.has_space(space):
			_deposit_points.append(MapLayout.unit_center(MapLayout.hex_of(space)))
			_deposit_pictures.append(MapSprites.deposit(view.deposits[space]))
			_deposit_fogged.append(not view.vision.has(space))


func _rebuild() -> void:
	_rebuild_places()
	_rebuild_deposits()
	ground.show_view(view)
	_visible_key = []
	_wagon_routes = { }
	_hex_spaces = []
	_hex_centers = PackedVector2Array()
	if view == null:
		return
	for space in view.spaces:
		if MapLayout.has_space(space):
			_hex_spaces.append(space)
			_hex_centers.append(MapLayout.unit_center(MapLayout.hex_of(space)))


func _draw() -> void:
	if view == null or clock == null or not camera.is_valid():
		return
	var radius := camera.hex_size
	var server_ms := clock.now_ms(ServerClock.device_now_ms())
	var visible := _visible_indices()
	ground.follow(camera)
	_draw_damage(radius)
	_draw_deposits(radius)
	_draw_places(radius)
	_draw_town_numbers(radius)
	if radius >= DETAIL_MIN_SIZE:
		_draw_details(visible, radius, server_ms)
	_draw_destination(radius)
	_draw_fight_rings(radius)
	under_units.emit()
	_draw_units(camera, radius, server_ms)
	# After the rings and discs, so that neither covers a dot.
	_draw_idle_bearers(camera, radius)
	_draw_bearers(camera, radius, server_ms)
	_draw_wagons(camera, radius, server_ms)
	_draw_lost_times(radius, server_ms)
	# After the discs and dots, so that none covers them.
	_draw_damaged_places(radius)
	_draw_repairs(radius)
	# After the repair badges, so that a crowded hex's badge does not cover a stopped unit's mark.
	_draw_unit_pauses(radius)
	_draw_fight_badges(radius)
	if view.spaces.has(highlight_space):
		_draw_outline(highlight_space, GamePalette.LINE, maxf(7.0, radius * 0.2))
		_draw_outline(highlight_space, GamePalette.DESTINATION, maxf(4.0, radius * 0.1))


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


## The outline of every space on screen with a damaged road.
func _draw_damage(radius: float) -> void:
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	for space in view.damaged:
		if not MapLayout.has_space(space):
			continue
		var center := MapLayout.center_of(space, camera)
		if rect.has_point(center):
			_draw_damaged_space(space, center, radius)


func _draw_damaged_space(space: String, center: Vector2, radius: float) -> void:
	var color := GamePalette.shade(GamePalette.DAMAGE, not view.vision.has(space))
	MapWarArt.damaged_space(self, MapLayout.corners(space, camera), center, radius, color)


## A badge on every damaged town and building on screen, whoever owns it, at any zoom (#507).
func _draw_damaged_places(radius: float) -> void:
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	for place in view.damaged_places:
		if not MapLayout.has_space(place.space):
			continue
		var center := MapLayout.center_of(place.space, camera)
		if rect.has_point(center):
			var at := center + MapWarArt.DAMAGED_PLACE_OFFSET * radius
			_draw_damaged_place(place.space, at, maxf(radius * 0.17, 5.0), place.is_stopped())


func _draw_damaged_place(space: String, at: Vector2, badge: float, stopped: bool) -> void:
	var color := GamePalette.shade(GamePalette.DAMAGE, not view.vision.has(space))
	MapWarArt.damaged_place(self, at, badge, stopped, color)


## A badge on every space the seat's own Builders are repairing, at any zoom. The server names a
## repair only while its Builder is in vision (#554); the repaired neighbour may lie outside it, so
## the badge is not dimmed there.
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


## The time until each lost bearer is due back, under the own hold that shows its grey ring.
func _draw_lost_times(radius: float, server_ms: int) -> void:
	var hold := view.hold_of(view.seat)
	var text := MapMarkers.lost_bearer_text(view, server_ms)
	if radius >= DETAIL_MIN_SIZE and not text.is_empty() and view.spaces.has(hold):
		var dots_end := (IDLE_BEARER_Y + IDLE_BEARER_RADIUS) * radius
		var drop := Vector2(0, MapWarArt.lost_text_baseline(radius, dots_end))
		var below := MapLayout.center_of(hold, camera) + drop
		_draw_lost_text(below, text, radius)


## Every deposit on screen, at any zoom and also outside the vision: they are public (#395).
func _draw_deposits(radius: float) -> void:
	_draw_pictures(_deposit_points, _deposit_pictures, _deposit_fogged, radius)


## The market, every hold and every town that is on screen. Always drawn, since a 12-player map is
## mostly seen from far away and these are what to find on it: where a place is is public.
func _draw_places(radius: float) -> void:
	_draw_pictures(_place_points, _place_pictures, _place_fogged, radius)


## Each unclaimed town's number beside its houses, while hexes are big enough to read it.
func _draw_town_numbers(radius: float) -> void:
	if radius < DETAIL_MIN_SIZE:
		return
	for space in _town_numbers:
		var at := MapLayout.center_of(space, camera) + TOWN_NUMBER_OFFSET * radius
		_draw_town_number(at, _town_numbers[space])


## A method, so that a test can see what is drawn.
func _draw_town_number(at: Vector2, seat: int) -> void:
	_draw_text_sized(at, str(seat), TEXT_MIN_SIZE + 2, 4, GamePalette.TEXT)


## Each picture on screen at its point, dimmed where it is outside the vision.
func _draw_pictures(
		points: PackedVector2Array,
		pictures: Array[MapSprites.Picture],
		fogged: Array[bool],
		radius: float,
) -> void:
	var rect := Rect2(Vector2.ZERO, size).grow(radius * 2.0)
	var pixel := MapGround.art_pixel(radius)
	for index in points.size():
		var at := camera.to_screen(points[index])
		if rect.has_point(at):
			pictures[index].paint(self, at, pixel, fogged[index])


## The text over a hex at this hex size: the place's name for a hold, town, market or capital, else
## the hex id; "" while hexes are too small to read.
func name_label(space: String, radius: float) -> String:
	if radius < NAME_MIN_SIZE:
		return ""
	return _place_names.get(space, space)


## White for a place in the vision; a little darker, but still easy to read, for one outside it and
## for the number of a hex.
func name_color(space: String) -> Color:
	var plain := not _place_names.has(space) or _place_name_fogged[space]
	return GamePalette.QUIET_TEXT if plain else GamePalette.TEXT


## Names and intel of the hexes on screen.
func _draw_details(visible: PackedInt32Array, radius: float, server_ms: int) -> void:
	for index in visible:
		var space := _hex_spaces[index]
		var center := MapLayout.center_of(space, camera)
		var label := name_label(space, radius)
		if not label.is_empty():
			var at := center + Vector2(0, -0.6) * radius
			_draw_text_sized(at, label, name_size(radius, _place_names.has(space)), 4, name_color(space))
	for entry in view.intel:
		if not MapLayout.has_space(entry.space):
			continue
		var text := MapMarkers.intel_text(entry, server_ms, view.server_time)
		if text.is_empty():
			continue
		var full := MapMarkers.intel_is_full(entry, server_ms, view.server_time)
		var color := GamePalette.FULL_INTEL if full else GamePalette.INTEL
		_draw_intel(MapLayout.center_of(entry.space, camera), radius, text, entry.rising, color)


## The order's destination gets a white outline.
func _draw_destination(radius: float) -> void:
	if order != null and MapLayout.has_space(order.destination):
		_draw_outline(order.destination, GamePalette.DESTINATION, maxf(2.5, radius * 0.1))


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
		_draw_idle_bearer(positions[index], radius * IDLE_BEARER_RADIUS, index >= waiting)


## A dot in the player's colour, or an empty grey ring for a lost bearer.
func _draw_idle_bearer(at: Vector2, dot: float, lost: bool) -> void:
	draw_circle(at, dot + 1.0, GamePalette.INK)
	if lost:
		draw_arc(at, dot * 0.8, 0.0, TAU, 12, GamePalette.LOST_BEARER, maxf(1.0, dot * 0.4))
	else:
		draw_circle(at, dot, GamePalette.player_color(view.seat))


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
	return _route_points(_route, _disc_offset(unit, radius), on)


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
	return _route_points(_preview, _disc_offset(unit, radius), on)


## Where a unit's disc is from the middle of its hex, in pixels.
func _disc_offset(unit: GameView.Unit, radius: float) -> Vector2:
	var offset := Vector2.ZERO
	for marker in MapMarkers.for_view(view):
		if marker.unit == unit:
			offset = marker.offset * radius
	return offset


## The pixel points of a route that starts `offset` from the middle of its first hex, at the
## walker's picture, and goes through the centre of each hex after it.
func _route_points(route: Array[String], offset: Vector2, on: MapCamera) -> PackedVector2Array:
	var points := PackedVector2Array()
	for index in route.size():
		var space := route[index]
		if not MapLayout.has_space(space):
			break
		var center := MapLayout.center_of(space, on)
		points.append(center + offset if index == 0 else center)
	return points


## Puts the Wagon popup over the map; the Wagons it shows get their paths drawn.
func add_wagon_info(info: WagonInfo) -> void:
	_wagon_info = info
	add_child(info)


## The Wagons the open popup shows, whoever's they are. Needs `view`.
func shown_wagons() -> Array[GameView.Wagon]:
	var shown: Array[GameView.Wagon] = []
	if _wagon_info != null:
		var ids := _wagon_info.shown_ids()
		for wagon in view.wagons:
			if ids.has(wagon.id):
				shown.append(wagon)
	return shown


## The pixel points of a Wagon's path: from its cart through the centre of each hex it will cross to
## its destination; fewer than two when none is left. Needs `view`.
func wagon_route_points(
		wagon: GameView.Wagon,
		on: MapCamera,
		radius: float,
		server_ms: int,
) -> PackedVector2Array:
	var key := "%s %s" % [wagon.id, MapLayout.space_of(wagon.travel, server_ms)]
	if not _wagon_routes.has(key):
		_wagon_routes[key] = RouteFinder.wagon_route(view, wagon, server_ms)
	var route: Array[String] = []
	route.assign(_wagon_routes[key])
	return _route_points(route, WAGON_OFFSET * radius, on)


## The route lines first, so they never cover a disc. The dashed preview goes over the solid line,
## which shows through its gaps where the two share hexes.
func _draw_units(on: MapCamera, radius: float, server_ms: int) -> void:
	var markers := MapMarkers.for_view(view)
	var route := selected_route_points(on, radius)
	if route.size() >= 2:
		# Outlined, so it reads on water as well as on land.
		_paint_line(route, GamePalette.LINE, ROUTE_WIDTH + 2.0)
		_paint_line(route, GamePalette.player_color(view.seat), ROUTE_WIDTH)
	for wagon in shown_wagons():
		var line := wagon_route_points(wagon, on, radius, server_ms)
		if line.size() >= 2:
			_paint_line(line, GamePalette.LINE, ROUTE_WIDTH + 2.0)
			_paint_line(line, GamePalette.player_color(wagon.seat), ROUTE_WIDTH)
	var preview := preview_route_points(on, radius)
	if preview.size() >= 2:
		var dash := clampf(radius * PREVIEW_DASH, PREVIEW_DASH_MIN, PREVIEW_DASH_MAX)
		_paint_dashed_line(preview, GamePalette.LINE, ROUTE_WIDTH + 2.0, dash)
		_paint_dashed_line(preview, GamePalette.DESTINATION, ROUTE_WIDTH, dash)
	for marker in markers:
		var travel := marker.travel()
		if travel == null or not show_progress:
			continue
		if travel.waiting:
			continue
		if not MapLayout.has_space(marker.space):
			continue
		var along := MapLayout.progress_position(travel, server_ms, on)
		_draw_progress_dot(
			along + marker.offset * radius,
			radius * DISC_RADIUS * 0.7,
			GamePalette.player_color(marker.unit.seat if marker.unit != null else marker.builder_seat),
		)
	for marker in markers:
		if MapLayout.has_space(marker.space):
			_draw_marker(marker, disc_center(marker, on), radius)


## A unit in its player's colour, another seat's with its seat number, a raider, or how many more
## there are.
func _draw_marker(marker: MapMarkers.Marker, at: Vector2, radius: float) -> void:
	if marker.builder_seat >= 0:
		_draw_builder(marker, at, radius)
		return
	if marker.unit == null and marker.enemy == null:
		_draw_text(at + Vector2(0, 0.1) * radius, marker.label, radius * 1.2, GamePalette.TEXT)
		return
	var chosen := order != null and marker.unit != null and marker.unit.id == order.unit_id
	if chosen:
		var ring := radius * SELECTED_RADIUS
		draw_arc(at, ring, 0.0, TAU, 32, GamePalette.LINE, 6.0)
		draw_arc(at, ring, 0.0, TAU, 32, GamePalette.DESTINATION, 3.0)
	if marker.enemy != null:
		_draw_raider(at, radius)
		return
	var unit := marker.unit
	MapSprites.unit(unit.kind, unit.seat).paint(self, at, MapGround.art_pixel(radius))
	if radius >= DETAIL_MIN_SIZE:
		var label := unit_label(marker)
		if not label.is_empty():
			_draw_text(at + UNIT_LABEL_OFFSET * radius, label, radius * 1.4, GamePalette.TEXT)
	if MapMarkers.is_wounded(unit):
		_draw_health(at, radius, unit)


## A Builder in its player's colour, another seat's with its seat number.
func _draw_builder(marker: MapMarkers.Marker, at: Vector2, radius: float) -> void:
	MapSprites.unit("builder", marker.builder_seat).paint(self, at, MapGround.art_pixel(radius))
	if radius >= DETAIL_MIN_SIZE and marker.faction == MapMarkers.Faction.ALLY:
		var label := str(marker.builder_seat)
		_draw_text(at + UNIT_LABEL_OFFSET * radius, label, radius * 1.4, GamePalette.TEXT)


## What is written beside a unit's picture: the seat of another player's unit, and the kind of one
## that has no picture of its own.
static func unit_label(marker: MapMarkers.Marker) -> String:
	if not MapSprites.UNIT_KINDS.has(marker.unit.kind):
		return marker.label
	return str(marker.unit.seat) if marker.faction == MapMarkers.Faction.ALLY else ""


## The pause badge on the disc of every unit and Builder that a fight has stopped.
func _draw_unit_pauses(radius: float) -> void:
	for marker in MapMarkers.for_view(view):
		var travel := marker.travel()
		if travel == null or not travel.waiting:
			continue
		if MapLayout.has_space(marker.space):
			_draw_pause(disc_center(marker, camera) + Vector2(0.2, -0.2) * radius, radius)


## The faded dot that shows how far along its step a walker is.
func _draw_progress_dot(at: Vector2, dot: float, color: Color) -> void:
	draw_circle(at, dot, Color(color, PROGRESS_ALPHA))


func _draw_raider(at: Vector2, radius: float) -> void:
	MapSprites.raider().paint(self, at, MapGround.art_pixel(radius))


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
			_draw_bearer(bearer.travel, server_ms, on, radius, view.seat)
	for other in view.others:
		if draws_bearer(other.travel):
			_draw_bearer(other.travel, server_ms, on, radius, other.seat)


func _draw_bearer(
		travel: GameView.Travel,
		server_ms: int,
		on: MapCamera,
		radius: float,
		seat: int,
) -> void:
	var color := GamePalette.player_color(seat)
	var offset := BEARER_OFFSET * radius
	var point := MapLayout.bearer_space_position(travel, server_ms, on) + offset
	var dot := bearer_radius(radius)
	if show_progress and not travel.waiting:
		var along := MapLayout.progress_position(travel, server_ms, on) + offset
		_draw_progress_dot(along, dot, color)
	MapWarArt.letter(self, point, dot, color)
	var above := point + Vector2(0, -dot - 3.0)
	var label := bearer_label(travel)
	if seat != view.seat:
		label = "%d %s" % [seat, label]
	_draw_text(above, label, radius * 0.8, GamePalette.TEXT)
	if travel.waiting:
		_draw_pause(point + Vector2(dot, dot) * 0.8, radius)


func _draw_wagons(on: MapCamera, radius: float, server_ms: int) -> void:
	for wagon in view.wagons:
		if draws_bearer(wagon.travel):
			_draw_wagon(wagon, server_ms, on, radius)


## A Wagon in its owner's colour where it is, labelled with where it is going; another seat's also
## carries its seat number.
func _draw_wagon(wagon: GameView.Wagon, server_ms: int, on: MapCamera, radius: float) -> void:
	var travel := wagon.travel
	var offset := WAGON_OFFSET * radius
	var point := MapLayout.bearer_space_position(travel, server_ms, on) + offset
	var pixel := maxf(MapGround.art_pixel(radius), WAGON_MIN_PIXEL)
	if show_progress and not travel.waiting:
		var along := MapLayout.progress_position(travel, server_ms, on) + offset
		_draw_progress_dot(along, bearer_radius(radius), GamePalette.player_color(wagon.seat))
	MapSprites.wagon(wagon.seat).paint(self, point, pixel)
	if radius >= DETAIL_MIN_SIZE:
		var label := bearer_label(travel)
		if wagon.seat != view.seat:
			label = "%d %s" % [wagon.seat, label]
		_draw_text(point + Vector2(0, -10.0 * pixel), label, radius * 0.8, GamePalette.TEXT)
	if travel.waiting:
		_draw_pause(point + Vector2(6.0, 4.0) * pixel, radius)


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
	_draw_text_sized(at, text, clampi(roundi(radius * 0.28), TEXT_MIN_SIZE, 18), 4, color)


## The font size of the name over a hex: a place's is larger than a hex's number.
static func name_size(radius: float, is_place: bool) -> int:
	if is_place:
		return clampi(roundi(radius * 0.32), 12, 26)
	return clampi(roundi(radius * 0.24), TEXT_MIN_SIZE, 18)


## The time under the lost dots, moved sideways as far as needed to stay on the map.
func _draw_lost_text(at: Vector2, text: String, radius: float) -> void:
	var font_size := MapWarArt.lost_text_size(radius)
	var font := ThemeDB.fallback_font
	var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
	var x := MapWarArt.text_center_inside(at.x, width, size.x)
	_draw_text_sized(Vector2(x, at.y), text, font_size, 3, GamePalette.QUIET_TEXT)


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
	var outline := GamePalette.TEXT_OUTLINE
	if outline_size > 0:
		var left := HORIZONTAL_ALIGNMENT_LEFT
		draw_string_outline(font, start, text, left, -1, font_size, outline_size, outline)
	draw_string(font, start, text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size, color)
