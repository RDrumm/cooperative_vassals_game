extends SceneTree
## Draws the standard pictures of the game (#477). `server/scripts/pictures.ts` runs it:
## `godot --path <project> -s tools/pictures/take_pictures.gd -- <plan.json>`. It runs the game's
## own main scene in a window, works its screens and saves the window's viewport, so nothing but
## the game is in a picture.
##
## It also runs inside earlier versions of the project, so it names none of the game's classes and
## asks each screen whether it has what a picture needs; a picture that cannot be taken is reported
## as skipped, with the reason.

const WAIT_FRAMES := 1200
const SETTLE_SECONDS := 0.6
const PICKER_SCRIPT := "game_picker_screen.gd"
const GAME_SCRIPT := "game_screen.gd"
const TOUCH_LAYOUT := "res://scripts/ui/touch_layout.gd"
const MAP_LAYOUT := "res://scripts/game/map_layout.gd"
const GAME_VIEW := "res://scripts/game/game_view.gd"
const CLOSE_HEXES := 7.0
const SCENE_HEXES := 5.0


## A script error stops only the function it is in, so the run would carry on and save wrong
## pictures; it is noted and ends the run instead.
class ScriptErrors:
	extends Logger
	var seen := false

	func _log_error(
			_function: String,
			_file: String,
			_line: int,
			_code: String,
			_rationale: String,
			_editor_notify: bool,
			error_type: int,
			_script_backtraces: Array[ScriptBacktrace],
	) -> void:
		if error_type == ERROR_TYPE_SCRIPT:
			seen = true


var _errors := ScriptErrors.new()
var _out := ""
var _main: Node


func _initialize() -> void:
	OS.add_logger(_errors)
	_run()


func _process(_delta: float) -> bool:
	if _errors.seen:
		quit(1)
	return false


func _run() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 1 or DisplayServer.get_name() == "headless":
		printerr("Usage (not headless): -s tools/pictures/take_pictures.gd -- <plan.json>")
		quit(1)
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	if not parsed is Dictionary:
		printerr("Cannot read the plan.")
		quit(1)
		return
	var plan: Dictionary = parsed
	_out = str(plan["out"])
	var shots: Dictionary[String, Dictionary] = { }
	for shot: Dictionary in plan["shots"]:
		shots[str(shot["name"])] = shot
		if shot.has("skip"):
			_report(str(shot["name"]), str(shot["skip"]))

	await process_frame
	root.borderless = true
	_resize(shots["01-game-list"], false)
	var scene: PackedScene = load(str(ProjectSettings.get_setting("application/run/main_scene")))
	_main = scene.instantiate()
	root.add_child(_main)
	await process_frame
	_drop_debug_strip()

	if not await _wait(_game_button_is_there):
		printerr("The list of games did not show a game.")
		quit(1)
		return
	await _capture("01-game-list", shots)
	_game_button().pressed.emit()
	if not await _wait(_map_has_view):
		printerr("The game screen did not show a map.")
		quit(1)
		return
	await _settle()

	await _map_player(shots)
	await _close_up("04-hold", shots, CLOSE_HEXES)
	await _close_up("06-fight", shots, SCENE_HEXES)
	await _close_up("07-damaged-road", shots, SCENE_HEXES)
	await _order(shots)
	await _phone(shots)
	await _revealed(shots)
	quit(1 if _errors.seen else 0)


func _report(picture: String, skip: String) -> void:
	var path := _out.path_join("results.jsonl")
	var mode := FileAccess.READ_WRITE if FileAccess.file_exists(path) else FileAccess.WRITE
	var file := FileAccess.open(path, mode)
	file.seek_end()
	var line := { "name": picture }
	if not skip.is_empty():
		line["skip"] = skip
	file.store_line(JSON.stringify(line))


## True when the picture is still to be taken.
func _wanted(picture: String, shots: Dictionary[String, Dictionary]) -> bool:
	return shots.has(picture) and not shots[picture].has("skip")


func _wait(check: Callable) -> bool:
	for frame in WAIT_FRAMES:
		if check.call():
			return true
		await create_timer(0.02).timeout
	return false


func _settle() -> void:
	await create_timer(SETTLE_SECONDS).timeout


## Sets the window to the shot's size. One unit of the UI is one pixel, except for a phone-shaped
## window of a version without a phone layout, which keeps the project's own stretching.
func _resize(shot: Dictionary, phone: bool) -> void:
	var size_list: Array = shot["size"]
	var window_size := Vector2i(int(size_list[0]), int(size_list[1]))
	root.size = window_size
	root.position = DisplayServer.screen_get_usable_rect().position
	if not phone or ResourceLoader.exists(TOUCH_LAYOUT):
		root.content_scale_size = window_size
	else:
		root.content_scale_size = Vector2i(
			int(ProjectSettings.get_setting("display/window/size/viewport_width")),
			int(ProjectSettings.get_setting("display/window/size/viewport_height")),
		)


func _capture(picture: String, shots: Dictionary[String, Dictionary]) -> void:
	if not _wanted(picture, shots):
		return
	await _settle()
	await RenderingServer.frame_post_draw
	var image := root.get_texture().get_image()
	var size_list: Array = shots[picture]["size"]
	if image.get_size() != Vector2i(int(size_list[0]), int(size_list[1])):
		_report(picture, "the window could not be made %s by %s on this screen" % size_list)
		return
	if image.save_png(_out.path_join(picture + ".png")) != OK:
		printerr("Cannot save %s" % picture)
		quit(1)
		return
	_report(picture, "")


## The debug build's server check along the top shows the server address and is not part of the
## game a player has.
func _drop_debug_strip() -> void:
	var strip: Variant = _main.get("_overlay")
	if strip is Control:
		(strip as Control).queue_free()
		_main.set("_overlay", null)
		var screen := _screen()
		if screen != null:
			screen.offset_top = 0.0


func _screen() -> Control:
	return _main.get("_current") as Control


func _screen_is(file: String) -> bool:
	var screen := _screen()
	return screen != null and (screen.get_script() as Script).resource_path.ends_with(file)


func _game_button() -> Button:
	if not _screen_is(PICKER_SCRIPT):
		return null
	var list := _screen().get("_list") as Node
	if list == null:
		return null
	for child in list.get_children():
		if child is Button:
			return child as Button
	return null


func _game_button_is_there() -> bool:
	return _game_button() != null


func _map() -> Control:
	return _screen().get("_map") as Control if _screen_is(GAME_SCRIPT) else null


func _map_has_view() -> bool:
	return _map() != null and _map().get("view") != null


## The map's camera, or null in a version whose map cannot be zoomed.
func _camera() -> Object:
	var camera: Variant = _map().get("camera")
	return camera as Object if camera is Object else null


func _point_of(space: String) -> Vector2:
	var layout: GDScript = load(MAP_LAYOUT)
	return layout.call("unit_center", layout.call("hex_of", space))


func _fit_whole_map() -> void:
	var camera := _camera()
	if camera != null:
		var area: Rect2 = _map().call("map_area")
		camera.call("zoom_about", area.get_center(), 0.0001)


func _look_at(point: Vector2, hexes_across: float) -> void:
	_camera().call("open_on", point, hexes_across)


func _map_player(shots: Dictionary[String, Dictionary]) -> void:
	_fit_whole_map()
	await _capture("02-map-player", shots)


func _close_up(picture: String, shots: Dictionary[String, Dictionary], hexes: float) -> void:
	if not _wanted(picture, shots):
		return
	if _camera() == null:
		_report(picture, "this version's map cannot be zoomed")
		return
	_look_at(_point_of(str(shots[picture]["space"])), hexes)
	await _capture(picture, shots)


## A unit chosen and a destination tapped, not yet sent.
func _order(shots: Dictionary[String, Dictionary]) -> void:
	if not _wanted("05-order", shots):
		return
	var shot := shots["05-order"]
	var map := _map()
	var screen := _screen()
	var orders: Variant = screen.get("_orders")
	if not map.has_signal("space_tapped") or not orders is Object:
		_report("05-order", "this version takes no orders on the map")
		return
	var from := str(shot["space"])
	var to := str(shot["destination"])
	_tap(map, from, str(shot["unitId"]))
	if screen.has_method("_on_unit_chosen"):
		screen.call("_on_unit_chosen", str(shot["unitId"]))
	_tap(map, to, "")
	await process_frame
	if str((orders as Object).get("destination")) != to:
		_report("05-order", "the order could not be put together in this version")
		return
	if _camera() != null:
		var middle := (_point_of(from) + _point_of(to)) / 2.0
		_look_at(middle, maxf(CLOSE_HEXES, _point_of(from).distance_to(_point_of(to)) * 1.2))
	await _capture("05-order", shots)
	if screen.has_method("_on_order_cancelled"):
		screen.call("_on_order_cancelled")


func _tap(map: Control, space: String, unit_id: String) -> void:
	for info: Dictionary in map.get_signal_list():
		if info["name"] == "space_tapped":
			if (info["args"] as Array).size() > 1:
				map.emit_signal("space_tapped", space, unit_id)
			else:
				map.emit_signal("space_tapped", space)


func _phone(shots: Dictionary[String, Dictionary]) -> void:
	if not _wanted("08-phone", shots):
		return
	_resize(shots["08-phone"], true)
	await _settle()
	if _camera() != null:
		var script: Script = _map().get_script()
		var across: float = script.get_script_constant_map().get("OPEN_HEXES_ACROSS", 9.0)
		_look_at(_point_of(str(shots["08-phone"]["space"])), across)
	await _capture("08-phone", shots)


## The map with the view made from the QA reveal. Polling stops first, so it is not replaced.
func _revealed(shots: Dictionary[String, Dictionary]) -> void:
	if not _wanted("03-map-revealed", shots):
		return
	_resize(shots["03-map-revealed"], false)
	await _settle()
	var poller: Variant = _screen().get("_poller")
	if poller is Object:
		(poller as Object).call("stop")
	var parser: GDScript = load(GAME_VIEW)
	var view: Variant = parser.call("parse", shots["03-map-revealed"]["view"])
	if view == null:
		_report("03-map-revealed", "this version's map could not read the view with nothing hidden")
		return
	_map().set("view", view)
	await process_frame
	_fit_whole_map()
	await _capture("03-map-revealed", shots)
