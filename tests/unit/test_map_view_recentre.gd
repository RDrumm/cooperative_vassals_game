extends GutTest
## Covers MapView.recentre_on_hold: after panning away, the own hold goes back to the middle.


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
