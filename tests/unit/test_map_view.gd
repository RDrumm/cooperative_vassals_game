extends GutTest
## Covers MapView without drawing: the idle bearer dots in the own hold, that the hold gets no
## outline, the opening view centred on the own hold, tap, drag, mouse wheel and pinch
## input (a tap on a hex still works while zoomed or panned and a drag is never a tap), the ground
## colours of every terrain, and that a generated 12-player map paints its ground.

const SIZE := Vector2(360, 300)
## Hexes of a small map: a row from the hold of seat 0 ("-3,0") to the hold of seat 1 ("3,-3").
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3", "0,1", "0,2"]


## A MapView that notes the spaces it outlines.
class OutlineMap:
	extends MapView

	var outlined: Array[String] = []

	func _draw_outline(space: String, color: Color, width: float) -> void:
		outlined.append(space)
		super(space, color, width)


func _bearer(state: String) -> GameView.OwnBearer:
	var bearer := GameView.OwnBearer.new()
	bearer.state = state
	return bearer


func _view(seat: int, states: Array[String]) -> GameView:
	var view := GameView.new()
	view.seat = seat
	view.spaces.assign(SPACES)
	view.holds = { 0: "-3,0", 1: "3,-3", 2: "0,2" }
	for state in states:
		view.own_bearers.append(_bearer(state))
	return view


func _map(seat: int, states: Array[String]) -> MapView:
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = _view(seat, states)
	return map


func _button(map: MapView, index: MouseButton, at: Vector2, pressed: bool) -> void:
	var event := InputEventMouseButton.new()
	event.button_index = index
	event.pressed = pressed
	event.position = at
	map._gui_input(event)


func _move(map: MapView, to: Vector2, by: Vector2) -> void:
	var event := InputEventMouseMotion.new()
	event.position = to
	event.relative = by
	event.button_mask = MOUSE_BUTTON_MASK_LEFT
	map._gui_input(event)


## One dot per own bearer waiting at the hold, none for one in another state, in a centred row below
## the middle of the own hold's hex.
func test_one_dot_per_bearer_at_the_hold() -> void:
	var map := _map(1, ["at_hold", "travelling", "at_hold", "at_hold"])
	var radius := map.camera.hex_size
	var center := MapLayout.center_of("3,-3", map.camera)
	var positions := map.idle_bearer_positions(map.camera, radius)
	assert_eq(positions.size(), 3)
	if positions.size() != 3:
		return
	var offsets: Array[float] = [-0.16, 0.0, 0.16]
	for index in 3:
		var expected := center + Vector2(offsets[index], MapView.IDLE_BEARER_Y) * radius
		assert_almost_eq(positions[index], expected, Vector2(0.01, 0.01), "dot %d" % index)


## No dots when no bearer waits at the hold, or when the view does not contain the own hold. A hold
## the view does not know of (the old stopgap that hid every bearer dot on a generated map) is the
## same case.
func test_no_dots_without_a_waiting_bearer_or_a_hold() -> void:
	var away := _map(0, ["travelling"])
	assert_eq(away.idle_bearer_positions(away.camera, 10.0).size(), 0, "none waiting")
	var no_hold := _map(0, ["at_hold"])
	no_hold.view.spaces.erase("-3,0")
	assert_eq(no_hold.idle_bearer_positions(no_hold.camera, 10.0).size(), 0, "hold not in view")
	var unknown := _map(0, ["at_hold"])
	unknown.view.holds.erase(0)
	assert_eq(unknown.idle_bearer_positions(unknown.camera, 10.0).size(), 0, "no hold named")


## Idle dots appear on a generated map's own hold: bearers on any hex id are drawn, not dropped.
func test_dots_are_drawn_on_a_generated_map() -> void:
	var map := _map(0, ["at_hold", "at_hold"])
	assert_eq(map.idle_bearer_positions(map.camera, map.camera.hex_size).size(), 2)


## A travelling bearer is drawn between hexes with ids, not for ids that are not hexes.
func test_bearers_are_drawn_only_between_hex_ids() -> void:
	var travel := GameView.Travel.new()
	travel.from_space = "-3,0"
	travel.to_space = "-2,0"
	assert_true(MapView.draws_bearer(travel))
	travel.to_space = "hub"
	assert_false(MapView.draws_bearer(travel))
	travel.from_space = ""
	assert_false(MapView.draws_bearer(travel))


## The own hold is not outlined: its player colour and the "My hold" button tell it apart.
func test_the_own_hold_is_not_outlined() -> void:
	var map := OutlineMap.new()
	map.size = SIZE
	map.order = OrderDraft.new()
	map.view = _view(0, [])
	map.clock = ServerClock.new()
	add_child_autofree(map)
	await wait_process_frames(2)
	assert_eq(map.outlined, [] as Array[String])
	map.order.destination = "0,0"
	map.queue_redraw()
	await wait_process_frames(2)
	assert_has(map.outlined, "0,0", "the destination still is")
	assert_does_not_have(map.outlined, "-3,0", "the own hold")


## The game opens centred on the seat's own hold: the hold's hex is in the middle of the area, and
## another seat's view is centred on its own hold.
func test_opens_centred_on_the_own_hold() -> void:
	var holds: Array[String] = ["-3,0", "3,-3", "0,2"]
	for seat in holds.size():
		var map := _map(seat, [])
		var at := MapLayout.center_of(holds[seat], map.camera)
		var middle := map.camera.area.get_center()
		var shown := map.camera.visible_unit_rect()
		var unit := MapLayout.unit_center(MapLayout.hex_of(holds[seat]))
		assert_true(shown.has_point(unit), "seat %d hold is on screen" % seat)
		# At the map's edge the limits keep the hold off the middle by at most half the area.
		assert_lt(at.distance_to(middle), map.camera.area.size.length() / 2.0, "seat %d" % seat)


## On a map big enough to scroll, the own hold sits exactly in the middle of the area.
func test_hold_is_exactly_in_the_middle_on_a_big_map() -> void:
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	var view := _view(1, [])
	for q in range(-12, 13):
		for r in range(-12, 13):
			if absi(q + r) <= 12:
				view.spaces.append("%d,%d" % [q, r])
	view.holds = { 0: "0,0", 1: "2,-6" }
	map.view = view
	var middle := map.camera.area.get_center()
	assert_almost_eq(MapLayout.center_of("2,-6", map.camera), middle, Vector2(0.01, 0.01))
	assert_gt(map.camera.hex_size, map.camera.fit_size(), "opened zoomed in")


## A refresh with the same map keeps the player's pan and zoom; a different map frames again.
func test_refresh_keeps_the_camera() -> void:
	var map := _map(0, [])
	var size_before := map.camera.hex_size
	_button(map, MOUSE_BUTTON_WHEEL_UP, Vector2(100, 100), true)
	var zoomed := map.camera.hex_size
	assert_ne(zoomed, size_before)
	map.view = _view(0, [])
	assert_eq(map.camera.hex_size, zoomed, "same map, same zoom")
	var bigger := _view(0, [])
	bigger.spaces.append("5,5")
	map.view = bigger
	assert_ne(map.camera.hex_size, zoomed, "a new map frames again")


## A press and release on a hex is a tap on it, also after zooming and panning, using the hex that
## was under the press.
func test_tap_works_while_zoomed_and_panned() -> void:
	var map := _map(0, [])
	watch_signals(map)
	_button(map, MOUSE_BUTTON_WHEEL_UP, map.camera.area.get_center(), true)
	_button(map, MOUSE_BUTTON_WHEEL_UP, Vector2(80, 90), true)
	map.camera.pan_by(Vector2(17, 9))
	for space in SPACES:
		var at := MapLayout.center_of(space, map.camera)
		if not map.map_area().has_point(at):
			continue
		_button(map, MOUSE_BUTTON_LEFT, at, true)
		_button(map, MOUSE_BUTTON_LEFT, at, false)
		assert_eq(get_signal_parameters(map, "space_tapped"), [space, ""], space)


## A press that moves past the threshold pans the map and is not a tap; a small wobble still is.
func test_drag_pans_and_is_not_a_tap() -> void:
	var map := _map(0, [])
	map.camera.zoom_about(map.camera.area.get_center(), 3.0)
	var centre_before := map.camera.center
	var start := Vector2(180, 150)
	watch_signals(map)
	_button(map, MOUSE_BUTTON_LEFT, start, true)
	_move(map, start + Vector2(4, 0), Vector2(4, 0))
	assert_eq(map.camera.center, centre_before, "below the threshold nothing moves")
	_move(map, start + Vector2(30, 0), Vector2(26, 0))
	_move(map, start + Vector2(40, 0), Vector2(10, 0))
	_button(map, MOUSE_BUTTON_LEFT, start + Vector2(40, 0), false)
	assert_ne(map.camera.center, centre_before, "the map moved")
	assert_signal_not_emitted(map, "space_tapped")
	_button(map, MOUSE_BUTTON_LEFT, start, true)
	_move(map, start + Vector2(3, 2), Vector2(3, 2))
	_button(map, MOUSE_BUTTON_LEFT, start + Vector2(3, 2), false)
	assert_signal_emit_count(map, "space_tapped", 1)


## The mouse wheel zooms about the pointer (up closer, down farther) and releasing the wheel does
## nothing.
func test_wheel_zooms_about_the_pointer() -> void:
	var map := _map(0, [])
	map.camera.zoom_about(map.camera.area.get_center(), 0.0001)
	map.camera.zoom_about(map.camera.area.get_center(), 1.5)
	var pointer := Vector2(190, 160)
	var before := map.camera.to_unit(pointer)
	var size_before := map.camera.hex_size
	_button(map, MOUSE_BUTTON_WHEEL_UP, pointer, true)
	_button(map, MOUSE_BUTTON_WHEEL_UP, pointer, false)
	assert_almost_eq(map.camera.hex_size, size_before * MapView.WHEEL_FACTOR, 0.0001)
	assert_almost_eq(map.camera.to_unit(pointer), before, Vector2(0.001, 0.001))
	_button(map, MOUSE_BUTTON_WHEEL_DOWN, pointer, true)
	assert_almost_eq(map.camera.hex_size, size_before, 0.0001)


func _touch(map: MapView, index: int, at: Vector2, pressed: bool) -> void:
	var event := InputEventScreenTouch.new()
	event.index = index
	event.position = at
	event.pressed = pressed
	map._gui_input(event)


func _finger(map: MapView, index: int, at: Vector2) -> void:
	var event := InputEventScreenDrag.new()
	event.index = index
	event.position = at
	map._gui_input(event)


## Two fingers moving apart zoom in about their midpoint and moving together zoom out; the lift of
## the fingers afterwards is not a tap, and a single finger tap works again after.
func test_pinch_zooms_and_is_not_a_tap() -> void:
	var map := _map(0, [])
	watch_signals(map)
	var size_before := map.camera.hex_size
	# The first finger also arrives as a mouse press on a hex; the lift of the fingers must not turn
	# it into a tap, in either order of the touch and mouse releases.
	var mid := MapLayout.center_of("0,0", map.camera)
	var left := mid + Vector2(-30, 0)
	var right := mid + Vector2(30, 0)
	_button(map, MOUSE_BUTTON_LEFT, left, true)
	_touch(map, 0, left, true)
	_touch(map, 1, right, true)
	_finger(map, 0, mid + Vector2(-50, 0))
	_finger(map, 1, mid + Vector2(50, 0))
	assert_gt(map.camera.hex_size, size_before, "fingers apart zoom in")
	var zoomed := map.camera.hex_size
	_finger(map, 0, left)
	_finger(map, 1, right)
	assert_lt(map.camera.hex_size, zoomed, "fingers together zoom out")
	_touch(map, 1, right, false)
	_touch(map, 0, left, false)
	_button(map, MOUSE_BUTTON_LEFT, left, false)
	assert_signal_not_emitted(map, "space_tapped", "mouse release after the touches")
	_button(map, MOUSE_BUTTON_LEFT, left, true)
	_touch(map, 0, left, true)
	_touch(map, 1, right, true)
	_button(map, MOUSE_BUTTON_LEFT, left, false)
	_touch(map, 1, right, false)
	_touch(map, 0, left, false)
	assert_signal_not_emitted(map, "space_tapped", "mouse release before the touches")
	var at := MapLayout.center_of("0,0", map.camera)
	_button(map, MOUSE_BUTTON_LEFT, at, true)
	_button(map, MOUSE_BUTTON_LEFT, at, false)
	assert_signal_emit_count(map, "space_tapped", 1)


## A touchpad pinch zooms, and the zoom stops at the limits.
func test_magnify_gesture_zooms_within_limits() -> void:
	var map := _map(0, [])
	var event := InputEventMagnifyGesture.new()
	event.position = Vector2(100, 100)
	event.factor = 1.5
	map._gui_input(event)
	assert_gt(map.camera.hex_size, map.camera.fit_size())
	event.factor = 1000.0
	map._gui_input(event)
	assert_almost_eq(map.camera.hex_size, MapCamera.MAX_HEX_SIZE, 0.0001)


## Every terrain has its own ground colour, each differing from the others; an unknown name is drawn
## as open; the capital is tinted, except its rivers, which read as one line through it (designer,
## 2026-12-19); fog darkens.
func test_ground_colours() -> void:
	var seen: Array[Color] = []
	for terrain in MapGround.KINDS:
		var plain := GamePalette.ground(terrain, false)
		assert_false(seen.has(plain[0]), terrain)
		seen.append(plain[0])
		var in_capital := GamePalette.ground(terrain, true)
		if terrain == "river":
			assert_eq(in_capital, plain, "no tint on a river")
		else:
			assert_ne(in_capital[0], plain[0], terrain)
		var dark := GamePalette.shade(plain[0], true)
		assert_lt(dark.get_luminance(), plain[0].get_luminance(), "fog over %s" % terrain)
		assert_eq(GamePalette.shade(plain[0], false), plain[0])
	assert_eq(GamePalette.ground("rough", false), GamePalette.ground("open", false))


## A 12-player sized map (about two thousand hexes) paints its ground, and the tap mapping on it is
## exact at the edge of the map.
func test_a_large_map_builds() -> void:
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	var view := GameView.new()
	var radius := 26
	for q in range(-radius, radius + 1):
		for r in range(maxi(-radius, -q - radius), mini(radius, -q + radius) + 1):
			var id := "%d,%d" % [q, r]
			view.spaces.append(id)
			var kinds := ["open", "forest", "hills", "mountains", "river", "lake"]
			view.terrain[id] = kinds[(q * 7 + r * 3 + 100) % 6]
	view.holds = { 0: "-20,0" }
	map.view = view
	assert_eq(view.spaces.size(), 3 * radius * (radius + 1) + 1)
	assert_eq(map.ground.paintings, 1)
	assert_eq(map.ground.terrain_of("26,-26"), view.terrain["26,-26"])
	assert_eq(map._hex_spaces.size(), view.spaces.size())
	watch_signals(map)
	for corner: String in ["26,-26", "-26,26", "26,0", "0,26"]:
		map.camera.center_on(MapLayout.unit_center(MapLayout.hex_of(corner)))
		var edge := MapLayout.center_of(corner, map.camera)
		assert_true(map.map_area().has_point(edge), "%s is on screen" % corner)
		_button(map, MOUSE_BUTTON_LEFT, edge, true)
		_button(map, MOUSE_BUTTON_LEFT, edge, false)
		assert_eq(get_signal_parameters(map, "space_tapped"), [corner, ""], corner)


## A refresh that changes nothing on the ground does not paint it again (the poll brings a view
## every few seconds); a change of vision, of the capital or of a road does, and leaves the trees
## and hills where they stood when only the vision changed.
func test_unchanged_refresh_keeps_the_ground() -> void:
	var map := _map(0, [])
	assert_eq(map.ground.paintings, 1)
	map.view = _view(0, ["at_hold"])
	assert_eq(map.ground.paintings, 1, "same map and vision")
	var seen := _view(0, [])
	seen.vision.append("-3,0")
	var features := map.ground.features
	map.view = seen
	assert_eq(map.ground.paintings, 2, "vision changed")
	assert_same(map.ground.features, features)
	var capital := _view(0, [])
	capital.vision.append("-3,0")
	capital.capital.append("0,0")
	map.view = capital
	assert_eq(map.ground.paintings, 3, "capital changed")
	var road := GameView.Edge.new()
	road.from_space = "-3,0"
	road.to_space = "-2,0"
	road.road_condition = 100.0
	capital.edges.append(road)
	map.view = capital
	assert_eq(map.ground.paintings, 4, "road built")
	road.road_condition = 40.0
	map.view = capital
	assert_eq(map.ground.paintings, 5, "road worn")


## Roads and places are worked out per view: a repaired road turns whole and a worn one broken
## with the next view, only roads between hex ids are kept, and places the view does not contain
## are skipped.
func test_roads_and_places_follow_the_view() -> void:
	var view := _view(0, [])
	view.market = "0,0"
	view.towns = { "-2,0": 0, "9,9": 0, "-1,0": GameView.UNCLAIMED }
	view.town_reserved = { "-2,0": 0, "9,9": 0, "-1,0": 1 }
	view.town_names = { "-2,0": "Marrowford", "9,9": "Cinderwick", "-1,0": "Thistlecombe" }
	var road := GameView.Edge.new()
	road.from_space = "-3,0"
	road.to_space = "-2,0"
	road.road_condition = 40.0
	var none := GameView.Edge.new()
	var named := GameView.Edge.new()
	named.from_space = "hub"
	named.to_space = "-2,0"
	named.road_condition = 100.0
	view.edges.assign([road, none, named])
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	var start := Vector2i(-3, 0)
	var hexes: Array[Vector2i] = [start, Vector2i(-2, 0)]
	assert_eq(map.ground.roads.sides.keys(), hexes, "only the road between hexes")
	assert_eq(map.ground.roads.road_at(start, Vector2i.RIGHT), MapRoads.Road.WORN)
	var drawn: Array[MapSprites.Picture] = [MapSprites.market()]
	for seat in 3:
		drawn.append(MapSprites.hold(seat))
	drawn.append_array([MapSprites.town(0), MapSprites.town(GameView.UNCLAIMED)])
	assert_eq(map._place_pictures, drawn, "market, 3 holds, a known town, an unclaimed town")
	road.road_condition = 100.0
	map.view = view
	assert_eq(map.ground.roads.road_at(start, Vector2i.RIGHT), MapRoads.Road.WHOLE, "repaired")


## A road that ends in a hex at the edge of the map is carried on, straight ahead, to the middle of
## that hex's outer side (designer, 2026-12-19). One that ends inside the map, at a hold or a town,
## or that the view does not name as a road exit, is not.
func test_roads_run_out_to_the_map_edge() -> void:
	var view := GameView.new()
	for q in range(-2, 3):
		for r in range(maxi(-2, -2 - q), mini(2, 2 - q) + 1):
			view.spaces.append("%d,%d" % [q, r])
	view.vision.assign(["1,0"])
	var ways: Array[Array] = [["1,0", "2,0"], ["0,0", "-1,0"], ["0,1", "0,2"], ["0,-1", "0,-2"]]
	ways.append_array([["0,1", "1,1"], ["1,0", "1,1"]])
	for way in ways:
		var road := GameView.Edge.new()
		road.from_space = way[0]
		road.to_space = way[1]
		road.road_condition = 40.0
		view.edges.append(road)
	view.road_exits = { "0,2": "0,1", "0,-2": "0,-1", "2,0": "1,0" }
	view.holds = { 0: "0,2" }
	view.towns = { "0,-2": 0 }
	view.town_names = { "0,-2": "Marrowford", "2,0": "Cinderwick" }
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	var last := Vector2i(2, 0)
	var worn := MapRoads.Road.WORN
	assert_eq(map.ground.roads.road_at(last, Vector2i.RIGHT), worn, "as the road it carries on")
	assert_eq(map.ground.roads.ways_out(last).size(), 2, "the road and its way out")
	assert_eq(map.ground.roads.ways_out(Vector2i(-1, 0)).size(), 1, "ends inside the map")
	var roads := map.ground.roads
	assert_eq(roads.ways_out(Vector2i(0, 2)).size(), 1, "stops at the hold")
	assert_eq(roads.ways_out(Vector2i(0, -2)).size(), 1, "stops at the town")
	view.towns["2,0"] = 0
	map.view = view
	assert_eq(map.ground.roads.ways_out(last).size(), 1, "a town at its end")
	view.towns.erase("2,0")
	view.road_exits.clear()
	map.view = view
	assert_eq(map.ground.roads.ways_out(last).size(), 1, "no exit named, none carried on")


## The visible hexes are worked out again only when the camera moves.
func test_visible_hexes_follow_the_camera() -> void:
	var map := _map(0, [])
	map.camera.zoom_about(map.camera.area.get_center(), 0.0001)
	map.camera.zoom_about(map.camera.area.get_center(), 3.0)
	var first := map._visible_indices()
	assert_same(map._visible_indices(), first, "still camera reuses the list")
	map.camera.pan_by(Vector2(500, 500))
	assert_ne(map._visible_indices(), first, "a pan gives a new list")
