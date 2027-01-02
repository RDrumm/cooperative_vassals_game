extends GutTest
## Covers the building ranges on the map (`MapBorders`, #521): that they are drawn only past the
## zoom point, in each owner's colour, from the spaces the server sends, with no line inside a
## range, and over the map but under what lies over it. Which spaces are in a range is the server's
## rule (`server/test/build-areas.test.ts`).

const PHONE_MAP := Vector2(412, 640)
const GOLDEN := "res://tests/contract/view_seat0.json"
const STORE_PATH := "user://test_map_borders.json"


class RecordingBorders:
	extends MapBorders
	var tints: Dictionary[String, Color] = { }
	var lines: Array[Array] = []

	func _paint_tint(space: String, _corners: PackedVector2Array, color: Color) -> void:
		tints[space] = color

	func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
		lines.append([points, color, width])


func _spaces(radius: int) -> Array[String]:
	var spaces: Array[String] = []
	for q in range(-radius, radius + 1):
		for r in range(maxi(-radius, -q - radius), mini(radius, -q + radius) + 1):
			spaces.append("%d,%d" % [q, r])
	return spaces


## A view of a map large enough to zoom out on, with the hold of seat 0 in the middle.
func _view() -> GameView:
	var view := GameView.new()
	view.spaces = _spaces(12)
	view.holds = { 0: "0,0" }
	view.build_areas = { 0: PackedStringArray(["0,0", "1,0"]), 1: PackedStringArray(["3,0"]) }
	return view


func _map(size: Vector2 = PHONE_MAP) -> MapView:
	var map: MapView = autofree(MapView.new())
	map.size = size
	map.view = _view()
	return map


## Sets the zoom so that `hexes` times as many hexes show as at the opening view's 9.
func _zoom_to(map: MapView, hexes: float) -> void:
	var factor := MapView.OPEN_HEXES_ACROSS / hexes
	map.camera.zoom_about(map.camera.area.get_center(), factor)


## The opening view has no ranges; they show once zoomed out to the switch point, and go again
## on the way back, at a phone's size, a small one and a PC's.
func test_shown_only_when_zoomed_out_past_the_opening_view() -> void:
	for size: Vector2 in [PHONE_MAP, Vector2(300, 220), Vector2(1900, 1700)]:
		var map := _map(size)
		assert_false(MapBorders.shown_at(map.camera), "opening view at %s" % size)
		_zoom_to(map, MapBorders.BORDER_HEXES_ACROSS - 0.2)
		assert_false(MapBorders.shown_at(map.camera), "just short of the switch point at %s" % size)
		var further := (MapBorders.BORDER_HEXES_ACROSS + 0.2) / (MapBorders.BORDER_HEXES_ACROSS - 0.2)
		_zoom_to(map, further * MapView.OPEN_HEXES_ACROSS)
		assert_true(MapBorders.shown_at(map.camera), "past the switch point at %s" % size)
		map.camera.zoom_about(map.camera.area.get_center(), 2.0)
		assert_false(MapBorders.shown_at(map.camera), "zoomed in again at %s" % size)


## A keyboard or another row over the screen shrinks the map without zooming, so it neither shows
## nor hides the ranges.
func test_a_smaller_map_area_changes_nothing() -> void:
	var map := _map()
	map.size = Vector2(412, 200)
	map.camera.set_area(map.map_area())
	assert_false(MapBorders.shown_at(map.camera))
	map.size = PHONE_MAP
	map.camera.set_area(map.map_area())
	_zoom_to(map, 14.0)
	map.size = Vector2(412, 200)
	map.camera.set_area(map.map_area())
	assert_true(MapBorders.shown_at(map.camera))


## Each space of a range is tinted in its owner's colour and each range has its own line on its
## own rim; a black player's is the light rim with a near-black line. A space in no range has none.
func test_drawn_in_the_owners_colour() -> void:
	var borders: RecordingBorders = autofree(RecordingBorders.new())
	var camera := MapCamera.new()
	camera.setup(MapLayout.unit_bounds(_spaces(12)), Rect2(Vector2.ZERO, PHONE_MAP))
	borders.show_view(_view())
	borders.follow(camera, true)
	borders._draw()
	assert_eq(borders.tints.size(), 3)
	assert_eq(borders.tints["0,0"], Color(GamePalette.player_color(0), GamePalette.RANGE_TINT))
	assert_eq(borders.tints["3,0"], Color(GamePalette.player(1)[1], GamePalette.BLACK_RANGE_TINT))
	var colors: Array[Color] = []
	for line in borders.lines:
		colors.append(line[1])
	var expected: Array[Color] = [
		GamePalette.INK,
		GamePalette.player_color(0),
		GamePalette.player(1)[3],
		GamePalette.player(1)[0],
	]
	assert_eq(colors, expected)


## Every seat's colours differ from the next one's, so that colour alone tells the owners apart.
func test_every_seat_has_its_own_colours() -> void:
	var tints: Array[Color] = []
	var lines: Array[Color] = []
	for seat in GamePalette.PLAYERS.size():
		assert_does_not_have(tints, GamePalette.range_tint(seat))
		assert_does_not_have(lines, GamePalette.range_line(seat))
		tints.append(GamePalette.range_tint(seat))
		lines.append(GamePalette.range_line(seat))


## One line goes round spaces that touch, with none between them; spaces apart have one each.
func test_one_outline_and_no_lines_inside() -> void:
	var one := MapBorders.loops_of(PackedStringArray(["0,0"]))
	assert_eq(one.size(), 1)
	assert_eq(one[0].points.size(), 6)
	var two := MapBorders.loops_of(PackedStringArray(["0,0", "1,0"]))
	assert_eq(two.size(), 1)
	assert_eq(two[0].points.size(), 10, "the side they share is left out")
	assert_eq(MapBorders.loops_of(PackedStringArray(["0,0", "3,0"])).size(), 2)
	# A space in no range with a range all round it: a line outside and one round the hole.
	var ring := PackedStringArray(["1,0", "1,-1", "0,-1", "-1,0", "-1,1", "0,1"])
	assert_eq(MapBorders.loops_of(ring).size(), 2)


## The line lies inside its range, so that the lines of two neighbouring ranges do not cover
## each other.
func test_the_line_is_set_inside_the_range() -> void:
	var camera := MapCamera.new()
	camera.setup(MapLayout.unit_bounds(_spaces(2)), Rect2(Vector2.ZERO, PHONE_MAP))
	var loop := MapBorders.loops_of(PackedStringArray(["0,0"]))[0]
	var line := loop.screen_points(camera)
	var center := MapLayout.center_of("0,0", camera)
	var corner := camera.hex_size
	for point in line:
		assert_almost_eq(point.distance_to(center), corner - MapBorders.INSET * 2.0 / sqrt(3.0), 0.01)


## The ranges lie over what the map draws and under the order row, the buttons and the panels.
func test_over_the_map_and_under_what_lies_over_it() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))))
	var session := Session.new(api, store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	store.clear()
	var map: MapView = screen._map
	var borders := screen._borders
	assert_same(borders.get_parent(), map)
	assert_false(borders.show_behind_parent, "over what the map draws")
	assert_eq(map.get_child(0), map.ground)
	assert_eq(borders.get_index(), 1)
	assert_gt(screen._order_overlay.get_index(), borders.get_index())
	assert_gt(screen._recentre_button.get_index(), borders.get_index())
	assert_false(borders.visible, "the opening view has none")
	map.camera.zoom_about(map.camera.area.get_center(), 0.5)
	map.camera.opened_size = map.camera.hex_size * 2.0
	await wait_process_frames(2)
	assert_true(borders.visible, "shown once zoomed out")


## The server's ranges are read by seat, an unclaimed town giving none of its own.
func test_reads_the_ranges_of_the_view() -> void:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	var view := GameView.parse(body)
	var sent: Array = (body["map"] as Dictionary)["buildAreas"]
	assert_eq(view.build_areas.size(), sent.size())
	for entry: Dictionary in sent:
		var spaces: Array = entry["spaces"]
		assert_eq(view.build_areas[int(entry["seat"])], PackedStringArray(spaces))
	assert_false(view.build_areas.has(GameView.UNCLAIMED))
