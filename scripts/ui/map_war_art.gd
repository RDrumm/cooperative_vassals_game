class_name MapWarArt
extends RefCounted
## The shapes the map draws for raiders, fights, wounds, damaged spaces, stopped walkers (#421) and
## spaces being repaired (#451).
## Each draws on the given canvas item at a pixel position; `MapView` decides what to draw from the
## view. Sizes are in hex sizes (`radius`), with a smallest size in pixels where the thing must
## still be seen on a phone when zoomed out.

const RAIDER_COLOR := Color(0.85, 0.1, 0.1)
const HORN_COLOR := Color(0.98, 0.94, 0.85)
const FIGHT_COLOR := Color(1.0, 0.15, 0.1)
const BADGE_COLOR := Color(1.0, 0.85, 0.1)
const DAMAGE_COLOR := Color(1.0, 0.5, 0.05)
const DAMAGE_DARK := Color(0.1, 0.05, 0.02)
const HEALTH_COLOR := Color(1.0, 0.3, 0.25)
const MISSING_COLOR := Color(0.35, 0.35, 0.38)
## Where the repair badge sits, in hex sizes from the hex's centre: upper left, clear of a single
## row of discs, the place's picture and the name. With two rows of discs it moves up.
const REPAIR_OFFSET := Vector2(-0.66, -0.38)
const CROWDED_REPAIR_OFFSET := Vector2(-0.5, -0.58)
## Above this full health, one bar stands for the health instead of a box per point.
const MAX_BOXES := 5
## The least the baseline of the lost bearers' return times lies below the hex's centre, in hex
## sizes: under the hex.
const LOST_TEXT_Y := 1.2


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


## The black frame around the health boxes of a disc at `at`.
static func health_frame(at: Vector2, radius: float, full: int) -> Rect2:
	var box := _health_box(radius)
	var width := box.x * _health_boxes(full)
	var top_left := at + Vector2(-width / 2.0, radius * 0.28)
	return Rect2(top_left - Vector2(1.5, 1.5), Vector2(width, box.y) + Vector2(3, 3))


static func _health_box(radius: float) -> Vector2:
	return Vector2(maxf(radius * 0.2, 4.0), maxf(radius * 0.16, 3.0))


static func _health_boxes(full: int) -> int:
	return full if full <= MAX_BOXES else 2


## Health boxes under a wounded Soldier's disc: red for what is left, grey for what is lost.
static func health(on: CanvasItem, at: Vector2, radius: float, left: int, full: int) -> void:
	var box := _health_box(radius)
	var boxes := _health_boxes(full)
	var width := box.x * boxes
	var frame := health_frame(at, radius, full)
	var top_left := frame.position + Vector2(1.5, 1.5)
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


## Where the repair badge of a hex with `discs` discs goes, from the hex's centre, in hex sizes.
static func repair_offset(discs: int) -> Vector2:
	return CROWDED_REPAIR_OFFSET if discs > MapMarkers.DISCS_PER_ROW else REPAIR_OFFSET


## The repair badge's radius in pixels; a crowded hex has less room for it.
static func repair_size(radius: float, discs: int) -> float:
	var part := 0.13 if discs > MapMarkers.DISCS_PER_ROW else 0.15
	return maxf(radius * part, 5.0)


## A hammer in an orange disc: a space that is being repaired (#451). `size` is the disc's radius.
static func repair(on: CanvasItem, at: Vector2, size: float) -> void:
	on.draw_circle(at, size + 1.5, Color.BLACK)
	on.draw_circle(at, size, DAMAGE_COLOR)
	var head := Vector2(0.2, -0.2) * size
	on.draw_line(at + Vector2(-0.55, 0.55) * size, at + head, DAMAGE_DARK, maxf(1.5, size * 0.24))
	var across := Vector2(0.4, 0.4) * size
	on.draw_line(at + head - across, at + head + across, DAMAGE_DARK, maxf(2.5, size * 0.46))


## A damaged space: a broken orange outline. `corners` are the hex's pixel corners;
## `color` is `DAMAGE_COLOR`, dimmed when the space is outside the vision.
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


static func lost_text_size(radius: float) -> int:
	return clampi(roundi(radius * 0.8 * 0.26), 8, 18)


## How far below the hex's centre, in pixels, the baseline of the return times lies: far enough that
## the digits, about three quarters of the font size tall, clear the bearer dots, which end
## `dots_end` pixels below the centre.
static func lost_text_baseline(radius: float, dots_end: float) -> float:
	return maxf(LOST_TEXT_Y * radius, dots_end + lost_text_size(radius) * 0.75 + 2.0)


## Where to centre a text of `width` that wants to be at `x`, so that it stays on a map that wide.
static func text_center_inside(x: float, width: float, map_width: float) -> float:
	var margin := width / 2.0 + 3.0
	return clampf(x, margin, maxf(margin, map_width - margin))

