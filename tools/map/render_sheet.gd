extends SceneTree
## Saves the map workbench's pages as PNG images. `server/scripts/map-workbench.ts` runs it:
## `godot --path . -s tools/map/render_sheet.gd -- <sheet.json> <output folder>`. It needs a window,
## since a headless Godot draws nothing.

const MapSheet := preload("res://tools/map/map_sheet.gd")
## The largest image side a graphics card is sure to draw.
const MAX_TEXTURE_PIXELS := 16384


## Notes script errors. One stops only the function it is in, so without this the drawing could
## carry on and save wrong pages, or never reach `quit` at all.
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


func _initialize() -> void:
	OS.add_logger(_errors)
	_run()


func _process(_delta: float) -> bool:
	if _errors.seen:
		quit(1)
	return false


func _run() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 2 or DisplayServer.get_name() == "headless":
		printerr("Usage (not headless): -s tools/map/render_sheet.gd -- <sheet.json> <folder>")
		quit(1)
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	if not parsed is Dictionary:
		printerr("Cannot read the sheet %s" % args[0])
		quit(1)
		return
	var sheet: Dictionary = parsed
	DisplayServer.window_set_title("Map workbench (drawing, closes by itself)")
	var pages := MapSheet.pages(sheet)
	if not _list_pages(pages, args[1]):
		quit(1)
		return
	for page: Dictionary in pages:
		var control := MapSheet.page_control(
			page["cells"] as Array, int(sheet["columns"]), int(sheet["mapSize"])
		)
		if maxf(control.size.x, control.size.y) > MAX_TEXTURE_PIXELS:
			printerr("The page %s is too large to draw: use a smaller --map-size." % page["name"])
			control.free()
			quit(1)
			return
		var viewport := SubViewport.new()
		viewport.size = Vector2i(control.size)
		viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
		viewport.add_child(control)
		root.add_child(viewport)
		await process_frame
		await process_frame
		await RenderingServer.frame_post_draw
		var path := args[1].path_join("%s.png" % str(page["name"]))
		if viewport.get_texture().get_image().save_png(path) != OK:
			printerr("Cannot save %s" % path)
			quit(1)
			return
		if _errors.seen:
			quit(1)
			return
		print("Saved %s" % path)
		viewport.queue_free()
	quit(1 if _errors.seen else 0)


## Writes the names of the pages to be saved, so the command can tell whether each one was.
func _list_pages(pages: Array[Dictionary], folder: String) -> bool:
	var names: Array = []
	for page: Dictionary in pages:
		names.append(page["name"])
	var file := FileAccess.open(folder.path_join("pages.json"), FileAccess.WRITE)
	if file == null:
		printerr("Cannot write into %s" % folder)
		return false
	file.store_string(JSON.stringify(names))
	return true
