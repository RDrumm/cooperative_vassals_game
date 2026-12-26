class_name MapTerrainArt
extends RefCounted
## The small pictures that tell the terrain kinds apart on the map, and the triangle they and the
## towns are built from. Each draws on the given canvas item.


## A small picture of a terrain kind in a hex: trees, humps, peaks, waves or ripples. Open ground
## has none.
static func picture(on: CanvasItem, terrain: String, center: Vector2, radius: float) -> void:
	match terrain:
		"forest":
			var tree := Color(0.12, 0.3, 0.14)
			for dot: Vector2 in [Vector2(-0.3, 0.1), Vector2(0.3, 0.1), Vector2(0.0, -0.2)]:
				var base := center + dot * radius
				var h := radius * 0.28
				on.draw_colored_polygon(triangle(base, -h, h * 0.6, h * 0.7), tree)
		"hills":
			var hump := Color(0.45, 0.34, 0.18)
			for dot: Vector2 in [Vector2(-0.28, 0.18), Vector2(0.28, 0.18), Vector2(0.0, -0.18)]:
				on.draw_arc(center + dot * radius, radius * 0.22, PI, TAU, 10, hump, maxf(1.5, radius * 0.06))
		"mountains":
			var peak := Color(0.3, 0.3, 0.34)
			for dot: Vector2 in [Vector2(-0.25, 0.2), Vector2(0.25, 0.2)]:
				var base := center + dot * radius
				var h := radius * 0.42
				on.draw_colored_polygon(triangle(base, -h, h * 0.5, h * 0.8), peak)
				on.draw_colored_polygon(triangle(base, -h, -h * 0.35, h * 0.3), Color.WHITE)
		"river":
			var wave := Color(0.85, 0.93, 1.0)
			for y: float in [-0.2, 0.15]:
				var points := PackedVector2Array()
				for step in 7:
					var x := -0.45 + step * 0.15
					points.append(center + Vector2(x, y + (0.06 if step % 2 == 0 else -0.06)) * radius)
				on.draw_polyline(points, wave, maxf(1.5, radius * 0.05))
		"lake":
			# Rings, so that a lake is told from a river by shape as well as by its darker blue.
			var ripple := Color(0.7, 0.83, 1.0)
			for ring: float in [0.16, 0.34]:
				on.draw_arc(center, radius * ring, 0.0, TAU, 20, ripple, maxf(1.5, radius * 0.05))


## A triangle whose apex is `top` above `at` and whose base is `bottom` below it, `half_width`
## either side of its middle.
static func triangle(
		at: Vector2,
		top: float,
		bottom: float,
		half_width: float,
) -> PackedVector2Array:
	return PackedVector2Array(
		[
			at + Vector2(0, top),
			at + Vector2(half_width, bottom),
			at + Vector2(-half_width, bottom),
		],
	)
