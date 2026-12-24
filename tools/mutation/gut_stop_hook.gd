## GUT pre-run hook for the mutation runner (issue #408): at the first test that fails it writes the
## marker file named by MUTATION_FAIL_MARKER and ends this Godot process, so no further test runs.
## tools/test/run.sh adds it only when GUT_PRE_RUN_SCRIPT is set, which only the runner does.
## It ends its own process because, on Windows, killing Git Bash's process tree from outside leaves
## grandchildren running.
extends GutHookScript


func run() -> void:
	var main: Object = gut
	main.connect(&"end_test", _stop_on_failure)


func _stop_on_failure() -> void:
	var main: Object = gut
	var test: Object = main.call(&"get_current_test_object")
	var failing: bool = test.call(&"is_failing")
	if not failing:
		return
	var marker := OS.get_environment("MUTATION_FAIL_MARKER")
	if marker.is_empty():
		return
	var file := FileAccess.open(marker, FileAccess.WRITE)
	if file == null:
		return
	file.store_string("{}")
	file.close()
	OS.kill(OS.get_process_id())
