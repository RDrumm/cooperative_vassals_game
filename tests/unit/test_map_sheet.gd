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
		cells.append({ "players": players, "seed": seed_number, "changes": [], "error": null })
	return cells


func _page(changes: Array) -> Control:
	var cells: Array = _sheet()["cells"]
	(cells[0] as Dictionary)["changes"] = changes
	var page := MapSheet.page_control(cells, 2, SIDE)
	add_child_autofree(page)
	return page


## The view of a generated map carries its terrain, roads, market, capital, holds, towns and units,
## sees every space (no fog) and belongs to no seat.
func test_view_of_a_map() -> void:
	var cell: Dictionary = (_sheet()["cells"] as Array)[0]
	var view := MapSheet.view_of(cell["map"] as Dictionary)
	assert_eq(view.spaces.size(), 7)
	assert_eq(view.vision, view.spaces)
	assert_eq(view.terrain["0,1"], "mountains")
	assert_eq(view.market, "0,0")
	assert_eq(view.capital, ["0,0"] as Array[String])
	assert_eq(view.hold_of(0), "-1,0")
	assert_eq(view.towns, { "1,0": 0 } as Dictionary[String, int])
	assert_eq(view.edges.size(), 1)
	assert_eq(view.edges[0].road_condition, 100.0)
	assert_eq(view.ally_units.size(), 1)
	assert_eq(view.ally_units[0].kind, "scout")
	assert_eq(view.hold_of(view.seat), "", "no hold is outlined as the viewer's own")


## A drawn cell is the game's `MapView`, zoomed out so that the whole map is on screen, also after
## it has entered the tree.
func test_the_whole_map_is_drawn() -> void:
	var page := _page([])
	await wait_process_frames(2)
	var maps := page.find_children("*", "Control", false, false).filter(
		func(child: Node) -> bool: return child is MapView
	)
	assert_eq(maps.size(), 1)
	var map := maps[0] as MapView
	assert_almost_eq(map.camera.hex_size, map.camera.fit_size(), 0.001)
	assert_true(map.camera.visible_unit_rect().grow(0.001).encloses(map.camera.bounds))
	assert_false(map.show_progress)


## Each cell is labelled with its player count, seed and changed settings, and a refused one says
## why instead of showing a map.
func test_labels_and_refusals() -> void:
	var page := _page([])
	var texts: Array[String] = []
	for child in page.get_children():
		if child is Label:
			texts.append((child as Label).text)
	assert_eq(texts.size(), 3)
	assert_eq(texts[0], "4 players - seed 5\ndefault settings")
	assert_string_contains(texts[1], "map_hold_spacing_hexes = 99 (default 10)")
	assert_string_starts_with(texts[2], "Not drawn: ")


## A label is tall enough for every line it shows, including several long settings that wrap.
func test_labels_are_not_cut_off() -> void:
	var page := _page(
		[
			"map_outer_width_players_per_hex = 5 (default 2)",
			"map_town_distance_hexes = 4 (default 3)",
			"map_capital_radius_players_per_hex = 100000 (default 4) and a long tail to wrap",
		],
	)
	await wait_process_frames(2)
	for child in page.get_children():
		if child is Label and not (child as Label).text.begins_with("Not drawn"):
			var label := child as Label
			assert_gt(label.get_line_count(), 1)
			assert_eq(label.get_visible_line_count(), label.get_line_count(), label.text)


## Each player count has its own page, continued on a further one past its rows.
func test_pages() -> void:
	var cells := _cells(4, 5) + _cells(8, 2)
	var pages := MapSheet.pages({ "cells": cells, "columns": 2, "rowsPerPage": 2 })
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
