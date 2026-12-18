extends SceneTree
## Saves the map workbench's pages as PNG images. `server/scripts/map-workbench.ts` runs it:
## `godot --path . -s tools/map/render_sheet.gd -- <sheet.json> <output folder>`. It needs a window,
## since a headless Godot draws nothing.

const MapSheet := preload("res://tools/map/map_sheet.gd")


func _initialize() -> void:
	_run()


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
	for page: Dictionary in MapSheet.pages(sheet):
		var control := MapSheet.page_control(
			page["cells"] as Array, int(sheet["columns"]), int(sheet["mapSize"])
		)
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
		print("Saved %s" % path)
		viewport.queue_free()
	quit(0)
