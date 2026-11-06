class_name MapLayout
extends RefCounted
## Where the fixed map's spaces are drawn, as fractions of the map area (0 to 1 each way), and where
## a travelling bearer is on its edge at a given server time.

const POSITIONS: Dictionary = {
	"A_hold": Vector2(0.07, 0.4),
	"a1": Vector2(0.2, 0.4),
	"a2": Vector2(0.33, 0.4),
	"hub": Vector2(0.5, 0.4),
	"b2": Vector2(0.67, 0.4),
	"b1": Vector2(0.8, 0.4),
	"B_hold": Vector2(0.93, 0.4),
	"c1": Vector2(0.5, 0.62),
	"C_hold": Vector2(0.5, 0.85),
}
## The hold of seat 0, 1 and 2 on the fixed map.
const HOLDS: Array[String] = ["A_hold", "B_hold", "C_hold"]


static func position_of(space: String) -> Vector2:
	var found: Variant = POSITIONS.get(space)
	if found is Vector2:
		var point: Vector2 = found
		return point
	return Vector2(0.5, 0.5)


static func hold_for_seat(seat: int) -> String:
	if seat >= 0 and seat < HOLDS.size():
		return HOLDS[seat]
	return ""


## Where a bearer is along its edge at `server_ms`, as a fraction position.
static func bearer_position(travel: GameView.Travel, server_ms: int) -> Vector2:
	var start := position_of(travel.from_space)
	var end := position_of(travel.to_space)
	return start.lerp(end, travel.progress(server_ms))


## Scales a fraction position into a pixel rectangle.
static func to_pixels(fraction: Vector2, area: Rect2) -> Vector2:
	return area.position + fraction * area.size
