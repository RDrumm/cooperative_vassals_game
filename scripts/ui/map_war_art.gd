class_name MapWarArt
extends RefCounted
## The shapes the map draws for raiders, fights, wounds, damaged spaces, stopped walkers and lost
## bearers (#421). Each draws on the given canvas item at a pixel position; `MapView` decides what
## to draw from the view. Sizes are in hex sizes (`radius`), with a smallest size in pixels where
## the thing must still be seen on a phone when zoomed out.

const RAIDER_COLOR := Color(0.85, 0.1, 0.1)
const HORN_COLOR := Color(0.98, 0.94, 0.85)
const FIGHT_COLOR := Color(1.0, 0.15, 0.1)
const BADGE_COLOR := Color(1.0, 0.85, 0.1)
const DAMAGE_COLOR := Color(1.0, 0.5, 0.05)
const DAMAGE_DARK := Color(0.1, 0.05, 0.02)
const HEALTH_COLOR := Color(1.0, 0.3, 0.25)
const MISSING_COLOR := Color(0.35, 0.35, 0.38)
const LOST_COLOR := Color(0.62, 0.62, 0.64)
const DARK := Color(0.1, 0.1, 0.12)
## Above this full health, one bar stands for the health instead of a box per point.
const MAX_BOXES := 5


## A horned red diamond; `size` is the diamond's half height.
static func raider(on: CanvasItem, at: Vector2, size: float) -> void:
	var diamond := PackedVector2Array(
		[
			at + Vector2(0, -size),
			at + Vector2(size, 0),
			at + Vector2(0, size),
			at + Vector2(-size, 0),
		],
	)
	var back := PackedVector2Array()
	for point in diamond:
		back.append(at + (point - at) * 1.25)
	on.draw_colored_polygon(back, Color.BLACK)
	on.draw_colored_polygon(diamond, RAIDER_COLOR)
	for side: float in [-1.0, 1.0]:
		var horn := PackedVector2Array(
			[
				at + Vector2(side * 0.2, -0.85) * size,
				at + Vector2(side * 1.05, -1.35) * size,
				at + Vector2(side * 0.6, -0.35) * size,
			],
		)
		on.draw_colored_polygon(horn, HORN_COLOR)


## The thick red ring around a fighting hex; `corners` are the hex's pixel corners.
static func fight_ring(on: CanvasItem, corners: PackedVector2Array, radius: float) -> void:
	var ring := corners.duplicate()
	ring.append(ring[0])
	on.draw_polyline(ring, Color.BLACK, maxf(5.0, radius * 0.2))
	on.draw_polyline(ring, FIGHT_COLOR, maxf(3.0, radius * 0.12))


## The crossed swords in a yellow disc of the fight marker.
static func swords(on: CanvasItem, at: Vector2, radius: float) -> void:
	var size := maxf(radius * 0.22, 6.0)
	on.draw_circle(at, size * 1.25, Color.BLACK)
	on.draw_circle(at, size * 1.1, BADGE_COLOR)
	for side: float in [-1.0, 1.0]:
		var tip := at + Vector2(side * 0.65, -0.65) * size
		var base := at + Vector2(-side * 0.6, 0.6) * size
		on.draw_line(base, tip, Color.BLACK, maxf(1.5, size * 0.24))
		var guard := base.lerp(tip, 0.28)
		var across := Vector2(side, 1).normalized() * size * 0.32
		on.draw_line(guard - across, guard + across, Color.BLACK, maxf(1.0, size * 0.2))


## Health boxes under a wounded Soldier's disc: red for what is left, grey for what is lost.
static func health(on: CanvasItem, at: Vector2, radius: float, left: int, full: int) -> void:
	var box := Vector2(maxf(radius * 0.2, 4.0), maxf(radius * 0.16, 3.0))
	var boxes := full if full <= MAX_BOXES else 2
	var width := box.x * boxes
	var top_left := at + Vector2(-width / 2.0, radius * 0.28)
	var frame := Rect2(top_left - Vector2(1.5, 1.5), Vector2(width, box.y) + Vector2(3, 3))
	on.draw_rect(frame, Color.BLACK)
	if full > MAX_BOXES:
		var filled := width * clampf(float(left) / float(full), 0.0, 1.0)
		on.draw_rect(Rect2(top_left, Vector2(width, box.y)), MISSING_COLOR)
		on.draw_rect(Rect2(top_left, Vector2(filled, box.y)), HEALTH_COLOR)
		return
	for index in boxes:
		var corner := top_left + Vector2(box.x * index, 0)
		var color := HEALTH_COLOR if index < left else MISSING_COLOR
		on.draw_rect(Rect2(corner, box - Vector2(1, 0)), color)


## The white pause badge of a bearer or Builder that a fight has stopped.
static func pause(on: CanvasItem, at: Vector2, radius: float) -> void:
	var size := maxf(radius * 0.13, 4.0)
	on.draw_circle(at, size + 1.0, Color.BLACK)
	on.draw_circle(at, size, Color.WHITE)
	for side: float in [-1.0, 1.0]:
		var bar := at + Vector2(side * size * 0.38 - size * 0.18, -size * 0.55)
		on.draw_rect(Rect2(bar, Vector2(size * 0.36, size * 1.1)), Color.BLACK)


## A damaged space: a broken orange outline and a cracked warning triangle. `corners` are the hex's
## pixel corners; `color` is `DAMAGE_COLOR`, dimmed when the space is outside the vision.
static func damaged_space(
		on: CanvasItem,
		corners: PackedVector2Array,
		center: Vector2,
		radius: float,
		color: Color,
) -> void:
	for index in corners.size():
		var from := corners[index].lerp(center, 0.1)
		var to := corners[(index + 1) % corners.size()].lerp(center, 0.1)
		on.draw_dashed_line(from, to, color, maxf(2.0, radius * 0.09), maxf(3.0, radius * 0.22))
	var at := center + Vector2(-0.45, 0.35) * radius
	var size := maxf(radius * 0.28, 5.0)
	var triangle := PackedVector2Array(
		[at + Vector2(0, -size), at + Vector2(size, size * 0.8), at + Vector2(-size, size * 0.8)],
	)
	on.draw_colored_polygon(triangle, color)
	var crack := PackedVector2Array(
		[
			at + Vector2(0.05, -0.5) * size,
			at + Vector2(-0.2, 0.1) * size,
			at + Vector2(0.15, 0.25) * size,
			at + Vector2(-0.05, 0.75) * size,
		],
	)
	on.draw_polyline(crack, Color.BLACK, maxf(1.0, size * 0.18))


## A grey crossed dot: a lost bearer at the hold.
static func lost_bearer(on: CanvasItem, at: Vector2, size: float) -> void:
	on.draw_circle(at, size + 1.5, Color.BLACK)
	on.draw_circle(at, size, LOST_COLOR)
	var arm := size * 0.6
	on.draw_line(at + Vector2(-arm, -arm), at + Vector2(arm, arm), DARK, 2.0)
	on.draw_line(at + Vector2(arm, -arm), at + Vector2(-arm, arm), DARK, 2.0)


## Where to centre a text of `width` that wants to be at `x`, so that it stays on a map that wide.
static func text_center_inside(x: float, width: float, map_width: float) -> float:
	var margin := width / 2.0 + 3.0
	return clampf(x, margin, maxf(margin, map_width - margin))

