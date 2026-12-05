extends GutTest
## Covers where the server URL comes from: the lookup order, the baked-in build config the Android
## export writes, and
## that ServerConfig stays free of any network-specific logic (the URL is the only per-environment
## value).

const TEMP_CONFIG := "user://test_build_config.cfg"

## True while a test has its own file at the real baked path, so `after_each` removes only that.
var _created_baked: bool = false


func after_each() -> void:
	if FileAccess.file_exists(TEMP_CONFIG):
		DirAccess.remove_absolute(TEMP_CONFIG)
	if _created_baked:
		DirAccess.remove_absolute(ServerConfig.BAKED_PATH)
		_created_baked = false


func _write_config(text: String) -> void:
	var file := FileAccess.open(TEMP_CONFIG, FileAccess.WRITE)
	file.store_string(text)
	file.close()


## The environment variable beats the baked URL, which beats the project setting, which beats the
## default; blanks are skipped.
func test_lookup_order() -> void:
	assert_eq(ServerConfig.choose("http://env", "https://baked", "https://setting"), "http://env")
	assert_eq(ServerConfig.choose("", "https://baked", "https://setting"), "https://baked")
	assert_eq(ServerConfig.choose(" ", " https://baked ", "https://setting"), "https://baked")
	assert_eq(ServerConfig.choose("", "", "https://setting"), "https://setting")
	assert_eq(ServerConfig.choose("", "", ""), ServerConfig.DEFAULT_URL)


## With nothing else said, a run takes the server URL from the CV_SERVER_URL environment variable,
## the name the local-run scripts export.
func test_resolve_reads_the_server_url_environment_variable() -> void:
	var env_name := "CV_SERVER_URL"
	var had := OS.has_environment(env_name)
	var before := OS.get_environment(env_name)
	OS.set_environment(env_name, "https://from-env.test")
	assert_eq(ServerConfig.resolve(), "https://from-env.test")
	if had:
		OS.set_environment(env_name, before)
	else:
		OS.unset_environment(env_name)


## The last-resort URL reaches a local server as it ships: `127.0.0.1` (not `localhost`, which can
## hang in Godot) on the server's default port, and allowed without cleartext permission.
func test_default_url_reaches_the_local_server() -> void:
	var config := FileAccess.get_file_as_string("res://server/src/config.ts")
	var pattern := RegEx.create_from_string('numberSetting\\("PORT", (\\d+),')
	var found := pattern.search(config)
	assert_not_null(found, "the server's default port is declared in config.ts")
	if found == null:
		return
	var url := ServerConfig.choose("", "", "")
	assert_eq(url, "http://127.0.0.1:%s" % found.get_string(1))
	assert_true(HttpApiClient.is_allowed_url(url))


## A URL is passed through untouched whatever it is: an http address on the home network and an
## https hosted address
## both come back exactly as written, with no port, scheme or address rewriting.
func test_url_is_passed_through_untouched() -> void:
	var urls: Array[String] = [
		"http://192.168.1.50:3000",
		"http://pc.local:8080",
		"https://game.example.com",
		"https://game.example.com:8443",
	]
	for url: String in urls:
		assert_eq(ServerConfig.choose("", url, ""), url)


## The baked build config is read from its `[build]` section: the server URL and the label, trimmed.
func test_read_baked_values() -> void:
	_write_config("[build]\nserver_url=\"https://game.example.com\"\nlabel=\" 0.1.0 debug \"\n")
	var url := ServerConfig.read_baked(ServerConfig.BAKED_URL_KEY, TEMP_CONFIG)
	assert_eq(url, "https://game.example.com")
	assert_eq(ServerConfig.build_label(TEMP_CONFIG), "0.1.0 debug")


## A missing file, an unreadable file or a missing key means "nothing baked in": the next source in
## the order is used,
## and the label says the build is unlabeled.
func test_missing_baked_config_is_empty() -> void:
	assert_eq(ServerConfig.read_baked(ServerConfig.BAKED_URL_KEY, "user://no_such_config.cfg"), "")
	assert_eq(ServerConfig.build_label("user://no_such_config.cfg"), ServerConfig.UNLABELED)
	_write_config("this is not a config file [[[")
	assert_eq(ServerConfig.read_baked(ServerConfig.BAKED_URL_KEY, TEMP_CONFIG), "")
	_write_config("[build]\nlabel=\"x\"\n")
	assert_eq(ServerConfig.read_baked(ServerConfig.BAKED_URL_KEY, TEMP_CONFIG), "")


## The generated file is git-ignored and the export preset ships it, so the build can read it; if
## either side is
## renamed without the other, the phone build would silently fall back to 127.0.0.1.
func test_baked_path_matches_gitignore_and_export_preset() -> void:
	var file_name := ServerConfig.BAKED_PATH.trim_prefix("res://")
	var ignore := FileAccess.get_file_as_string("res://.gitignore")
	var presets := FileAccess.get_file_as_string("res://export_presets.cfg")
	assert_true(ignore.contains(file_name), ".gitignore lists %s" % file_name)
	assert_true(presets.contains(file_name), "presets include %s" % file_name)


## ServerConfig holds no LAN-specific logic: no private address ranges or `.local` handling, and no
## port other than the
## local default. This fails if network special-casing is added to the class.
func test_server_config_has_no_network_specific_logic() -> void:
	var source := FileAccess.get_file_as_string("res://scripts/net/server_config.gd")
	for forbidden: String in ["192.168", "10.0.", "172.16", ".local", "is_private"]:
		assert_false(source.contains(forbidden), "mentions %s" % forbidden)
	assert_eq(source.count(":3000"), 1, "the only port is the local default")


## `resolve` with the real baked path warns about a stale file there: it calls `warn_if_stale`, so a
## killed build's leftover is reported. An existing file is left alone; otherwise one with no URL in
## it is written for the test and removed by `after_each`. Only a test run killed in between can
## leave it behind.
func test_resolve_warns_about_a_stale_file_at_the_real_baked_path() -> void:
	if not FileAccess.file_exists(ServerConfig.BAKED_PATH):
		var file := FileAccess.open(ServerConfig.BAKED_PATH, FileAccess.WRITE)
		var reason := error_string(FileAccess.get_open_error())
		assert_not_null(file, "cannot write %s: %s" % [ServerConfig.BAKED_PATH, reason])
		if file == null:
			return
		_created_baked = true
		file.store_string("[%s]\n" % ServerConfig.BAKED_SECTION)
		file.close()
	ServerConfig.reset_stale_warning()
	ServerConfig.resolve("CV_TEST_UNSET_SERVER_URL")
	assert_push_warning("exists but this is not an exported build")
	ServerConfig.reset_stale_warning()


## `resolve` applies the lookup order for real: the environment variable beats the baked file,
## which beats the project setting. (Swapping two of them makes one of these asserts fail.)
func test_resolve_applies_the_lookup_order() -> void:
	var env_name := "CV_TEST_SERVER_URL"
	var setting_name := "cooperative_vassals/test_server_url"
	_write_config("[build]\nserver_url=\"https://baked.test\"\n")
	ProjectSettings.set_setting(setting_name, "https://setting.test")
	OS.set_environment(env_name, "https://env.test")
	assert_eq(ServerConfig.resolve(env_name, setting_name, TEMP_CONFIG), "https://env.test")
	OS.unset_environment(env_name)
	assert_eq(ServerConfig.resolve(env_name, setting_name, TEMP_CONFIG), "https://baked.test")
	DirAccess.remove_absolute(TEMP_CONFIG)
	assert_eq(ServerConfig.resolve(env_name, setting_name, TEMP_CONFIG), "https://setting.test")
	ProjectSettings.set_setting(setting_name, null)
	assert_eq(ServerConfig.resolve(env_name, setting_name, TEMP_CONFIG), ServerConfig.DEFAULT_URL)


## A baked config found in a desktop or editor run (not an exported build, no `CV_SERVER_URL`)
## produces a warning that names the file; an exported build, an env var that wins, or no file
## produces none. Guards a killed build's leftover silently redirecting a desktop run.
func test_stale_warning_only_when_the_baked_url_would_be_used() -> void:
	var warning := ServerConfig.stale_warning(true, false, "", "res://x.cfg")
	assert_true(warning.contains("res://x.cfg"), "the warning names the file")
	assert_eq(ServerConfig.stale_warning(true, true), "", "an exported build expects the file")
	assert_eq(ServerConfig.stale_warning(false, false), "", "no file, nothing to warn about")
	assert_eq(ServerConfig.stale_warning(true, false, "http://env"), "", "the env var wins")


## The live path: with a real file the warning reaches the sink once per run, and not when the
## env var wins or in an exported build.
func test_warn_if_stale_fires_once_and_respects_env_and_export() -> void:
	_write_config('[build]\nserver_url="http://192.168.1.50:3000"\n')
	var sink_calls: Array[String] = []
	var sink := func(message: String) -> void: sink_calls.append(message)
	ServerConfig.reset_stale_warning()
	assert_false(ServerConfig.warn_if_stale(TEMP_CONFIG, "http://env", false, sink), "env wins")
	assert_false(ServerConfig.warn_if_stale(TEMP_CONFIG, "", true, sink), "exported build")
	assert_true(ServerConfig.warn_if_stale(TEMP_CONFIG, "", false, sink), "fires")
	assert_false(ServerConfig.warn_if_stale(TEMP_CONFIG, "", false, sink), "only once")
	assert_eq(sink_calls.size(), 1)
	ServerConfig.reset_stale_warning()
