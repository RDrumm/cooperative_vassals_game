extends GutTest
## Loads every .gd file under scripts/ so any parse error fails the suite.

const SCRIPTS_DIR := "res://scripts"


func _collect_scripts(dir_path: String) -> Array[String]:
	var found: Array[String] = []
	var dir := DirAccess.open(dir_path)
	if dir == null:
		return found
	for file_name: String in dir.get_files():
		if file_name.ends_with(".gd"):
			found.append(dir_path.path_join(file_name))
	for sub_dir: String in dir.get_directories():
		found.append_array(_collect_scripts(dir_path.path_join(sub_dir)))
	return found


## The scripts folder is present, so the parse check below cannot pass by finding nothing to load.
func test_scripts_directory_exists() -> void:
	assert_true(DirAccess.dir_exists_absolute(SCRIPTS_DIR), "%s is missing" % SCRIPTS_DIR)


## Every `.gd` file under `scripts/`, in subfolders too, loads and can be instantiated, so a script
## with a parse error fails here.
func test_all_scripts_parse() -> void:
	var paths := _collect_scripts(SCRIPTS_DIR)
	assert_has(paths, SCRIPTS_DIR + "/main.gd", "the folder itself is searched")
	assert_has(paths, SCRIPTS_DIR + "/game/game_view.gd", "subfolders are searched")
	for path: String in paths:
		var script := load(path) as GDScript
		var parsed := script != null and script.can_instantiate()
		assert_true(parsed, "Failed to load %s (parse error?)" % path)
