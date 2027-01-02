extends GutTest
## Covers the map workbench's pages (`tools/map/map_sheet.gd`, #344), drawn from the golden sheet
## the server test writes (`tests/contract/map_sheet.json`, a hand-made map): the whole map through
## the game's `MapView`, without fog, with a readable label, refused settings shown as text, and
## pages split by player count. Nothing here depends on how a generated map looks. Saving the images
## needs a window, so `render_sheet.gd` is only loaded here, not run.

const MapSheet := preload("res://tools/map/map_sheet.gd")
const GOLDEN := "res://tests/contract/map_sheet.json"
const SIDE := 900


func _sheet() -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	if not parsed is Dictionary:
		fail_test("%s is missing or not a JSON object" % GOLDEN)
		return { }
	var sheet: Dictionary = parsed
	return sheet


func _cells(players: int, count: int) -> Array:
	var cells: Array = []
	for seed_number in count:
		var cell := { "players": players, "seed": seed_number, "error": null }
		cell["changes"] = []
		cell["amounts"] = []
		cells.append(cell)
	return cells


func _page(changes: Array) -> Control:
	var cells: Array = _sheet()["cells"]
	(cells[0] as Dictionary)["changes"] = changes
	var page := MapSheet.page_control(cells, 2, SIDE)
	add_child_autofree(page)
	return page


func _maps(page: Control) -> Array[MapView]:
	var found: Array[MapView] = []
	for child in page.get_children():
		if child is MapView:
			found.append(child as MapView)
	return found


## The view of a generated map carries its terrain, roads, market, capital, holds, towns and units,
## sees every space (no fog) and belongs to no seat. Every terrain the server names is one the map
## draws, lake included.
func test_view_of_a_map() -> void:
	var cell: Dictionary = (_sheet()["cells"] as Array)[0]
	var view := MapSheet.view_of(cell["map"] as Dictionary)
	assert_eq(view.spaces.size(), 8)
	assert_eq(view.vision, view.spaces)
	assert_eq(view.terrain["0,1"], "mountains")
	assert_eq(view.terrain["2,-1"], "lake")
	for space in view.spaces:
		assert_true(MapGround.KINDS.has(view.terrain[space]), view.terrain[space])
	assert_eq(view.market, "0,0")
	assert_eq(view.capital, ["0,0"] as Array[String])
	assert_eq(view.hold_of(0), "-1,0")
	var towns: Dictionary[String, int] = { "1,0": 0, "2,-1": GameView.UNCLAIMED }
	assert_eq(view.towns, towns)
	assert_eq(view.town_reserved, { "1,0": 0, "2,-1": 0 } as Dictionary[String, int])
	var names := { "1,0": "town", "2,-1": "town" } as Dictionary[String, String]
	assert_eq(view.town_names, names, "every town can be named on the map (#457)")
	assert_eq(view.edges.size(), 1)
	assert_eq(view.edges[0].road_condition, 100.0)
	assert_eq(view.road_exits, { "-1,0": "0,0" } as Dictionary[String, String])
	var deposits: Dictionary[String, String] = { "0,-1": "stone", "1,0": "ore", "0,0": "gold" }
	assert_eq(view.deposits, deposits)
	assert_eq(view.ally_units.size(), 1)
	assert_eq(view.ally_units[0].kind, "scout")
	assert_eq(view.hold_of(view.seat), "", "no hold is outlined as the viewer's own")


## A drawn cell is the game's `MapView`, without the progress marker; a refused cell has none.
func test_a_drawn_cell_is_a_map_view() -> void:
	var page := _page([])
	await wait_process_frames(2)
	var maps := _maps(page)
	assert_eq(maps.size(), 1)
	assert_false(maps[0].show_progress)


## Each cell is labelled with its player count, seed, changed settings and terrain totals, and a
## refused one says why instead of showing a map.
func test_labels_and_refusals() -> void:
	var page := _page([])
	var texts: Array[String] = []
	for child in page.get_children():
		if child is Label:
			texts.append((child as Label).text)
	assert_eq(texts.size(), 3)
	assert_string_starts_with(texts[0], "4 players - seed 5\ndefault settings\nall: open ")
	assert_string_contains(texts[0], "\nmiddle ring: open ")
	assert_string_contains(texts[1], "map_hold_spacing_hexes = 99 (default 9)")
	assert_string_starts_with(texts[2], "Not drawn: ")


## A label is tall enough for every line it shows, including several long settings that wrap.
func test_labels_are_not_cut_off() -> void:
	var page := _page(
		[
			"map_outer_width_hexes = 5 (default 8)",
			"map_town_distance_hexes = 4 (default 3)",
			"map_forest_percent = 100000 (default 23) and a long tail to wrap",
		],
	)
	await wait_process_frames(2)
	for child in page.get_children():
		if child is Label and not (child as Label).text.begins_with("Not drawn"):
			var label := child as Label
			assert_gt(label.get_line_count(), 1)
			assert_eq(label.get_visible_line_count(), label.get_line_count(), label.text)


## A map far larger than the opening view, so that a map left zoomed in would not show all of it.
func _big_map(radius: int) -> Dictionary:
	var spaces: Array = []
	var terrain := { }
	for q in range(-radius, radius + 1):
		for r in range(maxi(-radius, -radius - q), mini(radius, radius - q) + 1):
			var space := "%d,%d" % [q, r]
			spaces.append(space)
			terrain[space] = "open"
	return {
		"spaces": spaces,
		"terrain": terrain,
		"deposits": { },
		"market": "0,0",
		"capital": ["0,0"],
		"roads": [],
		"roadExits": [],
		"domains": [],
	}


func _big_cells(count: int) -> Array:
	var cells := _cells(4, count)
	for cell: Dictionary in cells:
		cell["map"] = _big_map(12)
	return cells


## A large map is zoomed out until all of it is on screen.
func test_a_large_map_is_zoomed_out() -> void:
	var page := MapSheet.page_control(_big_cells(1), 1, SIDE)
	add_child_autofree(page)
	await wait_process_frames(2)
	var map := _maps(page)[0]
	assert_almost_eq(map.camera.hex_size, map.camera.fit_size(), 0.001)
	assert_true(map.camera.visible_unit_rect().grow(0.001).encloses(map.camera.bounds))


## Labels and maps sit beside and below each other on the page: none overlaps another or leaves it.
func test_nothing_on_a_page_overlaps() -> void:
	var page := MapSheet.page_control(_big_cells(4), 2, SIDE)
	add_child_autofree(page)
	var rects: Array[Rect2] = []
	for child: Control in page.get_children():
		if not child is ColorRect:
			rects.append(child.get_rect())
	assert_eq(rects.size(), 8)
	var whole := Rect2(Vector2.ZERO, page.size)
	for index in rects.size():
		assert_true(whole.encloses(rects[index]), "%s is on the page" % rects[index])
		for other in range(index + 1, rects.size()):
			assert_false(rects[index].intersects(rects[other]), "%d and %d overlap" % [index, other])


## Very large maps with tall labels get fewer rows to a page, so no page outgrows the graphics card.
func test_a_tall_page_is_split() -> void:
	var cells := _cells(4, 9)
	var changes: Array = []
	for index in 14:
		changes.append("map_setting_number_%d = 100000 (default 1)" % index)
	for cell: Dictionary in cells:
		cell["changes"] = changes
		cell["error"] = "refused"
	var sheet := { "cells": cells, "columns": 3, "rowsPerPage": 4, "mapSize": 4000 }
	var pages := MapSheet.pages(sheet)
	assert_gt(pages.size(), 1)
	var shown := 0
	for part: Dictionary in pages:
		var page := MapSheet.page_control(part["cells"] as Array, 3, 4000)
		add_child_autofree(page)
		assert_lte(page.size.y, float(MapSheet.MAX_PAGE_PIXELS))
		shown += (part["cells"] as Array).size()
	assert_eq(shown, 9)


## Each player count has its own page, continued on a further one past its rows.
func test_pages() -> void:
	var cells := _cells(4, 5) + _cells(8, 2)
	var sheet := { "cells": cells, "columns": 2, "rowsPerPage": 2, "mapSize": SIDE }
	var pages := MapSheet.pages(sheet)
	var names: Array[String] = []
	var sizes: Array[int] = []
	for page: Dictionary in pages:
		names.append(str(page["name"]))
		sizes.append((page["cells"] as Array).size())
	assert_eq(names, ["4-players", "4-players-2", "8-players"] as Array[String])
	assert_eq(sizes, [4, 1, 2] as Array[int])


## The script that saves the images loads without errors.
func test_render_script_loads() -> void:
	var script: GDScript = load("res://tools/map/render_sheet.gd")
	assert_true(script.can_instantiate())
