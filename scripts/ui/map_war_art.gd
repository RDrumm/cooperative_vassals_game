class_name MapWarArt
extends RefCounted
## The shapes the map draws for fights, wounds, damaged spaces, stopped walkers (#421) and
## spaces being repaired (#451).
## Each draws on the given canvas item at a pixel position; `MapView` decides what to draw from the
## view. Sizes are in hex sizes (`radius`), with a smallest size in pixels where the thing must
## still be seen on a phone when zoomed out.

## Where the repair badge sits, in hex sizes from the hex's centre: upper left, clear of a single
## row of discs, the place's picture and the name. With two rows of discs it moves up.
const REPAIR_OFFSET := Vector2(-0.66, -0.38)
const CROWDED_REPAIR_OFFSET := Vector2(-0.5, -0.58)
## Where a damaged town's or building's badge sits, in hex sizes from the hex's centre: its lower
## left, clear of the repair badge and the Wagon above it, the seat number and the intel line.
const DAMAGED_PLACE_OFFSET := Vector2(-0.62, 0.3)
## Above this full health, one bar stands for the health instead of a box per point.
const MAX_BOXES := 5
## The least the baseline of the lost bearers' return times lies below the hex's centre, in hex
## sizes: under the hex.
const LOST_TEXT_Y := 1.2


## The thick red ring around a fighting hex; `corners` are the hex's pixel corners.
static func fight_ring(on: CanvasItem, corners: PackedVector2Array, radius: float) -> void:
	var ring := corners.duplicate()
	ring.append(ring[0])
	on.draw_polyline(ring, GamePalette.INK, maxf(5.0, radius * 0.2))
	on.draw_polyline(ring, GamePalette.FIGHT, maxf(3.0, radius * 0.12))


## The crossed swords in a yellow disc of the fight marker.
static func swords(on: CanvasItem, at: Vector2, radius: float) -> void:
	var size := maxf(radius * 0.22, 6.0)
	on.draw_circle(at, size * 1.25, GamePalette.INK)
	on.draw_circle(at, size * 1.1, GamePalette.BADGE)
	for side: float in [-1.0, 1.0]:
		var tip := at + Vector2(side * 0.65, -0.65) * size
		var base := at + Vector2(-side * 0.6, 0.6) * size
		on.draw_line(base, tip, GamePalette.INK, maxf(1.5, size * 0.24))
		var guard := base.lerp(tip, 0.28)
		var across := Vector2(side, 1).normalized() * size * 0.32
		on.draw_line(guard - across, guard + across, GamePalette.INK, maxf(1.0, size * 0.2))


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
	on.draw_rect(frame, GamePalette.INK)
	if full > MAX_BOXES:
		var filled := width * clampf(float(left) / float(full), 0.0, 1.0)
		on.draw_rect(Rect2(top_left, Vector2(width, box.y)), GamePalette.HEALTH_GONE)
		on.draw_rect(Rect2(top_left, Vector2(filled, box.y)), GamePalette.HEALTH)
		return
	for index in boxes:
		var corner := top_left + Vector2(box.x * index, 0)
		var color := GamePalette.HEALTH if index < left else GamePalette.HEALTH_GONE
		on.draw_rect(Rect2(corner, box - Vector2(1, 0)), color)


## A travelling bearer: a letter with a seal in its player's colour. `half` is half its width.
static func letter(on: CanvasItem, at: Vector2, half: float, seal: Color) -> void:
	var paper := Rect2(at - Vector2(half, half * 0.75), Vector2(half * 2.0, half * 1.5))
	on.draw_rect(paper.grow(1.5), GamePalette.INK)
	on.draw_rect(paper, GamePalette.LETTER)
	var fold := PackedVector2Array([paper.position, at, paper.position + Vector2(paper.size.x, 0)])
	on.draw_polyline(fold, GamePalette.INK, maxf(1.0, half * 0.14))
	on.draw_circle(at + Vector2(0, half * 0.1), half * 0.52, GamePalette.INK)
	on.draw_circle(at + Vector2(0, half * 0.1), half * 0.42, seal)


## The white pause badge of a bearer, Builder or Wagon that a fight has stopped.
static func pause(on: CanvasItem, at: Vector2, radius: float) -> void:
	var size := maxf(radius * 0.13, 4.0)
	on.draw_circle(at, size + 1.0, GamePalette.INK)
	on.draw_circle(at, size, GamePalette.PAUSE)
	for side: float in [-1.0, 1.0]:
		var bar := at + Vector2(side * size * 0.38 - size * 0.18, -size * 0.55)
		on.draw_rect(Rect2(bar, Vector2(size * 0.36, size * 1.1)), GamePalette.INK)


## Where the repair badge of a hex with `discs` discs goes, from the hex's centre, in hex sizes.
static func repair_offset(discs: int) -> Vector2:
	return CROWDED_REPAIR_OFFSET if discs > MapMarkers.DISCS_PER_ROW else REPAIR_OFFSET


## The repair badge's radius in pixels; a crowded hex has less room for it.
static func repair_size(radius: float, discs: int) -> float:
	var part := 0.13 if discs > MapMarkers.DISCS_PER_ROW else 0.15
	return maxf(radius * part, 5.0)


## A hammer in an orange disc: a space that is being repaired (#451). `size` is the disc's radius.
static func repair(on: CanvasItem, at: Vector2, size: float) -> void:
	on.draw_circle(at, size + 1.5, GamePalette.INK)
	on.draw_circle(at, size, GamePalette.DAMAGE)
	var dark := GamePalette.DAMAGE_DARK
	var head := Vector2(0.2, -0.2) * size
	on.draw_line(at + Vector2(-0.55, 0.55) * size, at + head, dark, maxf(1.5, size * 0.24))
	var across := Vector2(0.4, 0.4) * size
	on.draw_line(at + head - across, at + head + across, dark, maxf(2.5, size * 0.46))


## A damaged town or building (#507): a crack in an orange disc, or, once it is fully damaged, an
## orange cross in a dark one. `color` is `GamePalette.DAMAGE`, dimmed when the space is outside the
## vision.
static func damaged_place(
		on: CanvasItem,
		at: Vector2,
		size: float,
		stopped: bool,
		color: Color,
) -> void:
	var dark := GamePalette.DAMAGE_DARK
	var width := maxf(1.5, size * 0.26)
	on.draw_circle(at, size + 1.5, color if stopped else GamePalette.INK)
	on.draw_circle(at, size, dark if stopped else color)
	if stopped:
		var arm := Vector2(0.45, 0.45) * size
		var across := Vector2(0.45, -0.45) * size
		on.draw_line(at - arm, at + arm, color, width)
		on.draw_line(at - across, at + across, color, width)
		return
	var crack := PackedVector2Array(
		[
			at + Vector2(0.15, -0.8) * size,
			at + Vector2(-0.25, -0.2) * size,
			at + Vector2(0.25, 0.2) * size,
			at + Vector2(-0.15, 0.8) * size,
		],
	)
	on.draw_polyline(crack, dark, width)


## A damaged road's space: a broken orange outline. `corners` are the hex's pixel corners;
## `color` is `GamePalette.DAMAGE`, dimmed when the space is outside the vision.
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

