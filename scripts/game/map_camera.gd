class_name MapCamera
extends RefCounted
## What part of the map is on screen: a zoom (the hex size in pixels, the distance from a hex's
## centre to a corner) and the map point at the middle of the pixel area. It does the maths for
## fitting the whole map, dragging, zooming about a point (mouse wheel, pinch) and keeps the view
## inside the map's limits. Map points are in "unit" coordinates, where hex size is 1 (see
## `MapLayout.unit_center`). No drawing or input here.

## The largest hex size, so a hex never grows past a comfortable tap target.
const MAX_HEX_SIZE := 90.0

## The pixel rectangle the map is shown in.
var area := Rect2()
## The rectangle all the map's hexes cover in unit coordinates.
var bounds := Rect2()
## The hex size in pixels. Between `fit_size()` and `max_size()` once `setup` has run.
var hex_size: float = 0.0
## The unit point shown at the middle of `area`.
var center := Vector2.ZERO


## Starts zoomed out, with the whole map in view.
func setup(map_bounds: Rect2, pixel_area: Rect2) -> void:
	bounds = map_bounds
	area = pixel_area
	hex_size = fit_size()
	center = bounds.get_center()
	_limit()


## The hex size at which the whole map just fits the area: the smallest zoom allowed. 0 when
## there is nothing to fit.
func fit_size() -> float:
	if bounds.size.x <= 0.0 or bounds.size.y <= 0.0:
		return 0.0
	return maxf(0.0, minf(area.size.x / bounds.size.x, area.size.y / bounds.size.y))


## The largest hex size allowed; never below the fit size.
func max_size() -> float:
	return maxf(MAX_HEX_SIZE, fit_size())


## The area changed (the window or the keyboard): keep what is in the middle where it is, as far as
## the limits allow.
func set_area(pixel_area: Rect2) -> void:
	var was_fit := is_zero_approx(hex_size - fit_size())
	area = pixel_area
	if was_fit:
		hex_size = fit_size()
	_limit()


func is_valid() -> bool:
	return hex_size > 0.0


## The pixel position of a unit point.
func to_screen(point: Vector2) -> Vector2:
	return area.get_center() + (point - center) * hex_size


## The unit point under a pixel position.
func to_unit(pixel: Vector2) -> Vector2:
	if hex_size <= 0.0:
		return center
	return center + (pixel - area.get_center()) / hex_size


## The unit rectangle that is on screen.
func visible_unit_rect() -> Rect2:
	if hex_size <= 0.0:
		return Rect2()
	var half := area.size / hex_size / 2.0
	return Rect2(center - half, half * 2.0)


## Drags the map by `pixels` (the map follows the finger).
func pan_by(pixels: Vector2) -> void:
	if hex_size <= 0.0:
		return
	center -= pixels / hex_size
	_limit()


## Zooms by `factor` (above 1 closer) keeping the unit point under `pixel` where it is.
func zoom_about(pixel: Vector2, factor: float) -> void:
	if hex_size <= 0.0 or factor <= 0.0:
		return
	var anchor := to_unit(pixel)
	hex_size = clampf(hex_size * factor, fit_size(), max_size())
	center = anchor - (pixel - area.get_center()) / hex_size
	_limit()


## Zooms so that about `hexes_across` hexes fit across the shorter side of the area and puts `point`
## in the middle, within the limits. Used for the opening view.
func open_on(point: Vector2, hexes_across: float) -> void:
	var shorter := minf(area.size.x, area.size.y)
	hex_size = shorter / (hexes_across * MapLayout.SQRT3)
	center_on(point)


## Puts a unit point in the middle of the area, as far as the limits allow.
func center_on(point: Vector2) -> void:
	center = point
	_limit()


## Keeps the view on the map: along an axis where the map is smaller than the area the map is
## centred, otherwise the area's edges stay inside the map's bounds.
func _limit() -> void:
	hex_size = clampf(hex_size, fit_size(), max_size())
	if hex_size <= 0.0:
		return
	var half := area.size / hex_size / 2.0
	for axis in 2:
		var low := bounds.position[axis] + half[axis]
		var high := bounds.end[axis] - half[axis]
		if low > high:
			center[axis] = bounds.get_center()[axis]
		else:
			center[axis] = clampf(center[axis], low, high)
