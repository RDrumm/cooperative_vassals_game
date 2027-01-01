class_name MapLossMarks
extends RefCounted
## The gravestones on the map where the player lost a Soldier or Builder (#454) or Wagon (#503), or
## had a Soldier or Scout disbanded for its upkeep (#509),
## drawn on `MapView` under the units (`under_units`), so that no disc or health box is ever
## covered. One stone per space, with a count when more were lost there, for `LIFETIME_MS` of game
## time from each loss or until the player removes it. A bearer's loss, one without a place (a
## Builder or Wagon lost out of sight) and one in a space the view does not contain get none.
## `space_of_tap` says which stone a tap on the map belongs to; it never takes the tap from the map.

## Three days of game time.
const LIFETIME_MS := 3 * 24 * 60 * 60 * 1000
const KINDS: Array[String] = ["soldier", "scout", "builder", "wagon"]
## Where the stone sits, in hex sizes from the hex's centre: right of the discs, clear of the intel
## line, the repair badge and a bearer's dot and pause badge. From three discs there is no room
## inside the hex, so it sits on the hex's right side, where the discs and health boxes over it hide
## the least of it.
const OFFSET := Vector2(0.66, 0.14)
const CROWDED_OFFSET := Vector2(0.88, 0.2)
## The most discs that leave room for the stone inside the hex.
const ROOMY_DISCS := 2

var map: MapView
## The unit ids of the losses whose stone the player removed.
var removed: SeenIds


func _init(p_map: MapView, p_removed: SeenIds) -> void:
	map = p_map
	removed = p_removed
	map.under_units.connect(_draw_stones)


## The losses that have a stone at game time `now_ms`, by space, newest first in each.
static func by_space(view: GameView, now_ms: int, gone: SeenIds) -> Dictionary[String, Array]:
	var found: Dictionary[String, Array] = { }
	for loss in view.losses:
		# The cheap checks first: the view's spaces are searched one by one, every frame.
		if now_ms - loss.lost_at >= LIFETIME_MS:
			continue
		if not KINDS.has(loss.kind) or gone.has(loss.unit_id):
			continue
		if not MapLayout.has_space(loss.space) or not view.spaces.has(loss.space):
			continue
		if not found.has(loss.space):
			found[loss.space] = []
		found[loss.space].push_front(loss)
	return found


static func offset_for(discs: int) -> Vector2:
	return CROWDED_OFFSET if discs > ROOMY_DISCS else OFFSET


## The stone's radius in pixels; a crowded hex has less room for it.
static func stone_size(radius: float, discs: int) -> float:
	var part := 0.13 if discs > ROOMY_DISCS else 0.17
	return maxf(radius * part, 6.0)


## The pixel centre of the stone in `space`.
func stone_center(space: String) -> Vector2:
	var offset := offset_for(MapMarkers.disc_count(map.view, space))
	return MapLayout.center_of(space, map.camera) + offset * map.camera.hex_size


## The space whose stone a tap at the pixel `point` is on, or "": a tap in the hex of a stone, or
## within half a touch target of the stone itself, the nearest stone winning.
func space_of_tap(point: Vector2) -> String:
	if map.view == null or map.clock == null or not map.camera.is_valid():
		return ""
	var marks := by_space(map.view, _now_ms(), removed)
	var tapped := MapLayout.space_at(point, map.camera)
	if marks.has(tapped):
		return tapped
	var nearest := ""
	var reach := TouchLayout.MIN_TOUCH_SIZE / 2.0
	for space: String in marks:
		var distance := point.distance_to(stone_center(space))
		if distance <= reach:
			nearest = space
			reach = distance
	return nearest


func _draw_stones() -> void:
	if map.view == null or map.clock == null or not map.camera.is_valid():
		return
	var marks := by_space(map.view, _now_ms(), removed)
	for space: String in marks:
		var discs := MapMarkers.disc_count(map.view, space)
		var badge := stone_size(map.camera.hex_size, discs)
		_draw_stone(space, stone_center(space), badge, marks[space].size())


func _now_ms() -> int:
	return map.clock.now_ms(ServerClock.device_now_ms())


## A gravestone with a cross, or with the number of losses when there are more than one. `size_px`
## is half its height. A method, so that a test can see what is drawn.
func _draw_stone(_space: String, at: Vector2, size_px: float, count: int) -> void:
	var outline := _stone_shape(at, size_px + 1.5)
	map.draw_colored_polygon(outline, GamePalette.INK)
	map.draw_colored_polygon(_stone_shape(at, size_px), GamePalette.GRAVE)
	if count > 1:
		var font := ThemeDB.fallback_font
		var font_size := maxi(roundi(size_px * 1.5), 9)
		var text := str(count)
		var width := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size).x
		var start := at + Vector2(-width / 2.0, font_size * 0.38)
		var ink := GamePalette.GRAVE_INK
		map.draw_string(font, start, text, HORIZONTAL_ALIGNMENT_LEFT, -1, font_size, ink)
		return
	var width_px := maxf(1.5, size_px * 0.22)
	var top := at + Vector2(0, -0.5) * size_px
	map.draw_line(top, at + Vector2(0, 0.6) * size_px, GamePalette.GRAVE_INK, width_px)
	var arm := Vector2(0.4, 0.0) * size_px
	var cross := at + Vector2(0, -0.15) * size_px
	map.draw_line(cross - arm, cross + arm, GamePalette.GRAVE_INK, width_px)


## An upright slab with a rounded top.
static func _stone_shape(at: Vector2, half: float) -> PackedVector2Array:
	var width := half * 0.8
	var shoulder := at.y - half + width
	var points := PackedVector2Array([Vector2(at.x - width, at.y + half)])
	for step in 9:
		var angle := PI + PI * step / 8.0
		points.append(Vector2(at.x, shoulder) + Vector2.from_angle(angle) * width)
	points.append(Vector2(at.x + width, at.y + half))
	return points
