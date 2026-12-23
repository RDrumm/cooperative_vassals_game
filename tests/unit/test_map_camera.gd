extends GutTest
## Covers MapCamera: the fit zoom, the zoom limits, dragging and zooming about a point keeping the
## point under the pointer fixed, the view staying inside the map, opening centred on a point, and
## the area changing.

const AREA := Rect2(4, 4, 400, 300)
const BOUNDS := Rect2(-20, -15, 40, 30)


func _camera() -> MapCamera:
	var camera := MapCamera.new()
	camera.setup(BOUNDS, AREA)
	return camera


## A new camera shows the whole map: the tighter side fits and the map is in the middle.
func test_setup_fits_the_whole_map() -> void:
	var camera := _camera()
	assert_almost_eq(camera.hex_size, 10.0, 0.0001)
	assert_eq(camera.center, BOUNDS.get_center())
	assert_almost_eq(camera.to_screen(BOUNDS.position).x, AREA.position.x, 0.001)
	assert_almost_eq(camera.to_screen(BOUNDS.end).x, AREA.end.x, 0.001)


## Zooming out never goes below the fit size and zooming in never above the largest size.
func test_zoom_limits() -> void:
	var camera := _camera()
	camera.zoom_about(AREA.get_center(), 0.01)
	assert_almost_eq(camera.hex_size, camera.fit_size(), 0.0001, "no farther out than the fit")
	for count in 100:
		camera.zoom_about(AREA.get_center(), 2.0)
	assert_almost_eq(camera.hex_size, MapCamera.MAX_HEX_SIZE, 0.0001, "no closer than the maximum")
	camera.zoom_about(AREA.get_center(), -1.0)
	assert_almost_eq(camera.hex_size, MapCamera.MAX_HEX_SIZE, 0.0001, "a bad factor changes nothing")


## A map too small to reach the maximum zoom still has a valid range (the fit size).
func test_max_size_is_never_below_the_fit() -> void:
	var camera := MapCamera.new()
	camera.setup(Rect2(0, 0, 0.5, 0.5), AREA)
	assert_gte(camera.max_size(), camera.fit_size())
	assert_eq(camera.hex_size, camera.fit_size())


## Zooming about a pixel keeps the map point under it where it is.
func test_zoom_keeps_the_point_under_the_pointer() -> void:
	var camera := _camera()
	camera.zoom_about(AREA.get_center(), 3.0)
	for pixel: Vector2 in [Vector2(120, 90), Vector2(300, 200), Vector2(210, 160)]:
		var before := camera.to_unit(pixel)
		camera.zoom_about(pixel, 1.5)
		assert_almost_eq(camera.to_unit(pixel), before, Vector2(0.001, 0.001), str(pixel))


## A drag moves the map with the pointer, and it stops at the map's edge: the area never leaves the
## bounds.
func test_pan_follows_the_pointer_and_stops_at_the_edge() -> void:
	var camera := _camera()
	camera.zoom_about(AREA.get_center(), 4.0)
	var before := camera.to_screen(Vector2(1, 1))
	camera.pan_by(Vector2(30, -12))
	assert_almost_eq(camera.to_screen(Vector2(1, 1)), before + Vector2(30, -12), Vector2(0.001, 0.001))
	camera.pan_by(Vector2(100000, 100000))
	var seen := camera.visible_unit_rect()
	assert_almost_eq(seen.position.x, BOUNDS.position.x, 0.001, "left edge of the map reached")
	assert_almost_eq(seen.position.y, BOUNDS.position.y, 0.001, "top edge of the map reached")
	camera.pan_by(Vector2(-100000, -100000))
	seen = camera.visible_unit_rect()
	assert_almost_eq(seen.end.x, BOUNDS.end.x, 0.001, "right edge of the map reached")
	assert_almost_eq(seen.end.y, BOUNDS.end.y, 0.001, "bottom edge of the map reached")


## At the fit zoom the map is smaller than the area on one axis, so a drag cannot move it that way.
func test_pan_on_the_loose_axis_does_nothing() -> void:
	var camera := _camera()
	camera.pan_by(Vector2(50, 50))
	assert_eq(camera.center, BOUNDS.get_center())


## Opening on a point shows about the wanted number of hexes across the shorter side with the point
## in the middle, or as near as the limits allow.
func test_open_on_centres_the_point() -> void:
	var camera := MapCamera.new()
	camera.setup(Rect2(-400, -300, 800, 600), AREA)
	camera.open_on(Vector2(100, 50), 9.0)
	assert_almost_eq(camera.hex_size, 300.0 / (9.0 * MapLayout.SQRT3), 0.0001)
	assert_almost_eq(camera.to_screen(Vector2(100, 50)), AREA.get_center(), Vector2(0.001, 0.001))
	camera.open_on(Vector2(-399, -299), 9.0)
	assert_almost_eq(camera.visible_unit_rect().position, Vector2(-400, -300), Vector2(0.001, 0.001))


## A resize keeps the zoom unless the map was fitted (then it re-fits), and re-applies the limits.
func test_set_area() -> void:
	var camera := _camera()
	camera.set_area(Rect2(0, 0, 200, 100))
	assert_almost_eq(camera.hex_size, 100.0 / 30.0, 0.0001, "a fitted map re-fits")
	camera.zoom_about(Vector2(100, 50), 4.0)
	var zoomed := camera.hex_size
	camera.set_area(Rect2(0, 0, 200, 80))
	assert_eq(camera.hex_size, zoomed, "a zoomed map keeps its zoom")
	assert_false(MapCamera.new().is_valid())
	assert_true(camera.is_valid())


## Panning and zooming before there is a map or an area do nothing and cause no error.
func test_empty_camera_is_inert() -> void:
	var camera := MapCamera.new()
	camera.pan_by(Vector2(5, 5))
	camera.zoom_about(Vector2(5, 5), 2.0)
	assert_eq(camera.hex_size, 0.0)
	assert_eq(camera.visible_unit_rect(), Rect2())
	assert_eq(camera.to_unit(Vector2(3, 3)), Vector2.ZERO)


## A covered bottom lets the map be dragged that far past its lower edge only; removing the cover
## keeps the view until it is dragged back, also when zooming.
func test_covered_bottom_moves_the_lower_limit() -> void:
	var camera := _camera()
	camera.zoom_about(AREA.get_center(), 4.0)
	camera.pan_by(Vector2(0, -10000))
	var edge := camera.to_screen(BOUNDS.end).y
	assert_almost_eq(edge, AREA.end.y, 0.001)
	camera.covered_bottom = 100.0
	assert_almost_eq(camera.to_screen(BOUNDS.end).y, edge, 0.001, "covering moves nothing")
	camera.pan_by(Vector2(0, -10000))
	assert_almost_eq(camera.to_screen(BOUNDS.end).y, AREA.end.y - 100.0, 0.001)
	camera.pan_by(Vector2(0, 10000))
	assert_almost_eq(camera.to_screen(BOUNDS.position).y, AREA.position.y, 0.001, "top unchanged")
	camera.pan_by(Vector2(0, -10000))
	camera.covered_bottom = 0.0
	camera.zoom_about(AREA.get_center(), 1.1)
	assert_lt(camera.to_screen(BOUNDS.end).y, AREA.end.y - 50.0, "zooming does not jump back")
	var past := camera.area.end.y - camera.to_screen(BOUNDS.end).y
	camera.set_area(Rect2(4, 4, 400, 340))
	assert_almost_eq(camera.area.end.y - camera.to_screen(BOUNDS.end).y, past, 0.001, "nor resizing")
	camera.pan_by(Vector2(0, 30))
	var back := camera.to_screen(BOUNDS.end).y
	camera.pan_by(Vector2(0, -30))
	assert_almost_eq(camera.to_screen(BOUNDS.end).y, back, 0.001, "no farther than it was")


## On a map shorter than its area, a view dragged under the cover stays where it is when it is next
## moved without the cover, and can only be dragged back.
func test_covered_bottom_on_a_map_shorter_than_the_area() -> void:
	var camera := MapCamera.new()
	camera.setup(Rect2(-20, -5, 40, 10), AREA)
	camera.covered_bottom = 150.0
	camera.pan_by(Vector2(0, -10000))
	var under := camera.center.y
	assert_gt(under, 0.0, "dragged under the cover")
	camera.covered_bottom = 0.0
	camera.pan_by(Vector2(5, 0))
	assert_almost_eq(camera.center.y, under, 0.001, "no jump")
	camera.pan_by(Vector2(0, -20))
	assert_almost_eq(camera.center.y, under, 0.001, "no farther")
	camera.pan_by(Vector2(0, 10000))
	assert_almost_eq(camera.center.y, 0.0, 0.001, "back in the middle")
