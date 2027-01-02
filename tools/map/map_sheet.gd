extends RefCounted
## Lays out the map workbench's pages (#344) from the sheet `server/scripts/map-workbench.ts`
## writes: a label and a map for each cell, the map drawn by the game's own `MapView`, zoomed out to
## show all of it and without fog. `render_sheet.gd` saves the pages as images.

const BACKGROUND := Color(0.1, 0.1, 0.12)
const TEXT_COLOR := Color(0.95, 0.95, 0.95)
const ERROR_COLOR := Color(1.0, 0.45, 0.4)
const GAP := 12.0
## A map's height as a share of its width: the hexagon of hexes is wider than it is tall.
const HEIGHT_SHARE := 0.88
## The label font is the map size over this, and never below `MIN_FONT_SIZE`.
const FONT_DIVISOR := 38
const MIN_FONT_SIZE := 14
## A page is split before its height passes this many pixels, which graphics cards can draw.
const MAX_PAGE_PIXELS := 16000
## Room for the space a label puts between its lines, per line.
const LINE_GAP := 6.0
## A generated map has no town names (#457): a game draws them, not the map.
const TOWN_LABEL := "town"


## A view of a whole generated map as the game draws it: every space in vision, every road, hold and
## town, and the starting units. It belongs to no seat, so no hold is outlined as the viewer's own.
static func view_of(map: Dictionary) -> GameView:
	var view := GameView.new()
	view.seat = -1
	view.spaces.assign(map["spaces"] as Array)
	view.vision.assign(view.spaces)
	view.capital.assign(map["capital"] as Array)
	view.market = str(map["market"])
	var terrain: Dictionary = map["terrain"]
	for space in view.spaces:
		view.terrain[space] = str(terrain[space])
	var deposits: Dictionary = map["deposits"]
	for space: String in deposits:
		view.deposits[space] = str(deposits[space])
	for road: Dictionary in map["roads"] as Array:
		var edge := GameView.Edge.new()
		edge.from_space = str(road["from"])
		edge.to_space = str(road["to"])
		var condition: float = road["condition"]
		edge.road_condition = condition
		view.edges.append(edge)
	for exit: Dictionary in map["roadExits"] as Array:
		view.road_exits[str(exit["space"])] = str(exit["from"])
	for domain: Dictionary in map["domains"] as Array:
		var seat: int = int(domain["seat"])
		view.holds[seat] = str(domain["hold"])
		for town: String in domain["towns"] as Array:
			view.towns[town] = seat
			view.town_reserved[town] = seat
			view.town_names[town] = TOWN_LABEL
		for town: String in domain["outerTowns"] as Array:
			view.towns[town] = GameView.UNCLAIMED
			view.town_reserved[town] = seat
			view.town_names[town] = TOWN_LABEL
		for raw: Dictionary in domain["units"] as Array:
			var unit := GameView.Unit.new()
			unit.id = "%d-%d" % [seat, view.ally_units.size()]
			unit.seat = seat
			unit.kind = str(raw["kind"])
			unit.space = str(raw["space"])
			view.ally_units.append(unit)
	return view


## A map view `side` pixels wide showing the whole of `map`.
static func map_control(map: Dictionary, side: float) -> MapView:
	var control := MapView.new()
	control.mouse_filter = Control.MOUSE_FILTER_IGNORE
	control.show_progress = false
	control.clock = ServerClock.new()
	# The size first: a view given to a control with no size would later open zoomed on one spot.
	control.size = Vector2(side, side * HEIGHT_SHARE)
	control.view = view_of(map)
	control.camera.setup(MapLayout.unit_bounds(control.view.spaces), control.map_area())
	return control


static func label_text(cell: Dictionary) -> String:
	var players: int = int(cell["players"])
	var lines: Array[String] = ["%d players - seed %d" % [players, int(cell["seed"])]]
	var changes: Array = cell["changes"]
	if changes.is_empty():
		lines.append("default settings")
	for change: String in changes:
		lines.append(change)
	for amount: String in cell["amounts"] as Array:
		lines.append(amount)
	return "\n".join(lines)


## The sheet's cells split into pages: one player count to a page, continued on another when it has
## more rows than fit. Each page is `{ name, cells }`, the name being its file name without ".png".
static func pages(sheet: Dictionary) -> Array[Dictionary]:
	var by_players: Dictionary[int, Array] = { }
	for cell: Dictionary in sheet["cells"] as Array:
		var players: int = int(cell["players"])
		if not by_players.has(players):
			by_players[players] = []
		by_players[players].append(cell)
	var columns: int = int(sheet["columns"])
	var map_size: int = int(sheet["mapSize"])
	var result: Array[Dictionary] = []
	for players: int in by_players:
		var cells: Array = by_players[players]
		var row_height := _label_height(cells, map_size) + map_size * HEIGHT_SHARE + GAP
		var fitting := maxi(1, floori((MAX_PAGE_PIXELS - GAP) / row_height))
		var per_page: int = columns * mini(int(sheet["rowsPerPage"]), fitting)
		for part in ceili(cells.size() / float(per_page)):
			var page_name := "%d-players" % players
			if part > 0:
				page_name += "-%d" % (part + 1)
			var on_page := cells.slice(part * per_page, (part + 1) * per_page)
			result.append({ "name": page_name, "cells": on_page })
	return result


## One page as a control of the page's size: the cells row by row, `columns` across.
static func page_control(cells: Array, columns: int, map_size: int) -> Control:
	var font_size := _font_size(map_size)
	var label_height := _label_height(cells, map_size)
	var map_height := map_size * HEIGHT_SHARE
	var step := Vector2(map_size + GAP, label_height + map_height + GAP)
	var rows := ceili(cells.size() / float(columns))
	var page := Control.new()
	page.size = Vector2(columns, rows) * step + Vector2(GAP, GAP)
	var background := ColorRect.new()
	background.color = BACKGROUND
	background.size = page.size
	page.add_child(background)
	for index in cells.size():
		var cell: Dictionary = cells[index]
		var at := Vector2(index % columns, index / columns) * step + Vector2(GAP, GAP)
		var label_size := Vector2(map_size, label_height)
		page.add_child(_label(label_text(cell), at, label_size, font_size, TEXT_COLOR))
		var map_at := at + Vector2(0, label_height)
		if cell["error"] == null:
			var control := map_control(cell["map"] as Dictionary, map_size)
			control.position = map_at
			page.add_child(control)
		else:
			var text := "Not drawn: %s" % str(cell["error"])
			var area := Vector2(map_size, map_height)
			page.add_child(_label(text, map_at, area, font_size, ERROR_COLOR))
	return page


static func _font_size(map_size: int) -> int:
	return maxi(map_size / FONT_DIVISOR, MIN_FONT_SIZE)


## The room the tallest of the cells' labels needs.
static func _label_height(cells: Array, map_size: int) -> float:
	var tallest := 0.0
	for cell: Dictionary in cells:
		var needed := _text_height(label_text(cell), map_size, _font_size(map_size))
		tallest = maxf(tallest, needed)
	return tallest


## The height a label of `width` pixels needs for `text`, wrapped lines included.
static func _text_height(text: String, width: float, font_size: int) -> float:
	var font := ThemeDB.fallback_font
	var left := HORIZONTAL_ALIGNMENT_LEFT
	var wrapped := font.get_multiline_string_size(text, left, width, font_size).y
	var lines := roundi(wrapped / font.get_height(font_size))
	return ceilf(wrapped + (lines + 1) * LINE_GAP)


static func _label(
		text: String,
		at: Vector2,
		label_size: Vector2,
		font_size: int,
		color: Color,
) -> Label:
	var label := Label.new()
	label.text = text
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	label.clip_text = true
	label.add_theme_font_size_override("font_size", font_size)
	label.add_theme_color_override("font_color", color)
	label.position = at
	label.size = label_size
	return label
