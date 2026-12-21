extends GutTest
## Covers MapView.recentre_on_hold (after panning away the own hold goes back to the middle) and the
## hex labels that name places.


## Panning away and recentring brings the hold back to the middle at the same zoom.
func test_recentre_on_hold_after_panning() -> void:
	var view := GameView.new()
	view.seat = 1
	view.spaces.assign(["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3"])
	view.holds = { 0: "-3,0", 1: "3,-3" }
	var map: MapView = autofree(MapView.new())
	map.size = Vector2(360, 300)
	map.view = view
	var hold := MapLayout.unit_center(MapLayout.hex_of("3,-3"))
	map.camera.open_on(hold, 3.0)
	var zoom := map.camera.hex_size
	map.camera.center_on(Vector2.ZERO)
	map.recentre_on_hold()
	var expected := MapCamera.new()
	expected.setup(map.camera.bounds, map.camera.area)
	expected.hex_size = zoom
	expected.center_on(hold)
	assert_lt(map.camera.center.distance_to(expected.center), 0.01)
	assert_gt(map.camera.center.distance_to(Vector2.ZERO), 0.1)
	assert_eq(map.camera.hex_size, zoom)


## A hold, town, market or capital is labelled with its name instead of its hex id, only once the
## hexes are big enough to read; other hexes keep the id, and a fogged place's name is dimmed.
func test_hex_labels_name_places() -> void:
	var view := GameView.new()
	view.seat = 1
	view.spaces.assign(["-3,0", "-2,0", "-1,0", "0,0", "1,-1", "2,-2", "3,-3"])
	view.holds = { 0: "-3,0", 1: "3,-3" }
	view.vision.assign(["3,-3"])
	var map: MapView = autofree(MapView.new())
	map.size = Vector2(360, 300)
	map.view = view
	var big := MapView.NAME_MIN_SIZE
	assert_eq(map.name_label("3,-3", big), "your hold")
	assert_eq(map.name_label("-3,0", big), "Seat 0's hold")
	assert_eq(map.name_label("0,0", big), "0,0")
	assert_eq(map.name_label("3,-3", big - 1.0), "", "too small to read")
	assert_eq(map.name_color("3,-3"), Color.WHITE)
	assert_ne(map.name_color("-3,0"), Color.WHITE, "fogged place is dimmed")
