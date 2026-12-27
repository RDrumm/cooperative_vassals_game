class_name MapPlaceArt
extends RefCounted
## The pictures of the places on the map: the market, a hold and a town. Each draws on the given
## canvas item at a pixel position, dimmed when the place is outside the vision.

const HOLD_COLOR := Color(0.16, 0.16, 0.2)
const TOWN_COLOR := Color(0.95, 0.92, 0.85)
const MARKET_COLOR := Color(1.0, 0.82, 0.25)
## The walls of a town that nobody has claimed, to tell it from a seat's own.
const UNCLAIMED_TOWN_COLOR := Color(0.85, 0.45, 0.75)


## The market's coin; `MapView` writes the letter on it.
static func market(on: CanvasItem, at: Vector2, radius: float, fogged: bool) -> void:
	on.draw_circle(at, radius * 0.5, MapView.shade(HOLD_COLOR, fogged))
	on.draw_circle(at, radius * 0.4, MapView.shade(MARKET_COLOR, fogged))


## A hold: a dark square with a lighter one inside, bigger than a town.
static func hold(on: CanvasItem, at: Vector2, radius: float, fogged: bool) -> void:
	var half := Vector2.ONE * radius * 0.42
	on.draw_rect(Rect2(at - half, half * 2.0), MapView.shade(HOLD_COLOR, fogged))
	var inner := half * 0.55
	on.draw_rect(Rect2(at - inner, inner * 2.0), MapView.shade(TOWN_COLOR, fogged))


## A town: a small house, a square with a roof.
static func town(on: CanvasItem, at: Vector2, radius: float, walls: Color, fogged: bool) -> void:
	var half := radius * 0.28
	var roof := MapTerrainArt.triangle(at, -half * 1.5, -half * 0.1, half * 1.3)
	var wall := Rect2(at + Vector2(-half, -half * 0.1), Vector2(half * 2.0, half * 1.4))
	on.draw_rect(wall, MapView.shade(walls, fogged))
	on.draw_colored_polygon(roof, MapView.shade(HOLD_COLOR, fogged))
