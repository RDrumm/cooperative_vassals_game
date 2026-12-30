extends GutTest
## Covers the committed Android export presets and the debug-only cleartext overlay: the presets
## build with Gradle, ship
## the baked server config, hold no signing secrets, and only the debug overlay turns cleartext on.
## The shell checks in
## `tools/android/` cover the same ground (and the built APK); this keeps the guarantee inside the
## GUT suite too.
## Also covers the push plugin's export setup (#125, `docs/push.md`): only Core and Messaging are
## enabled, the Firebase config stays out of the packed files, and the vendored libraries match
## their recorded checksums.

const VENDOR_DIR := "res://third_party/godotx-firebase/3.1.0"
const PRESETS_PATH := "res://export_presets.cfg"
const DEBUG_OVERLAY := "res://tools/android/overlay/standardDebug/AndroidManifest.xml"


func _presets() -> ConfigFile:
	var config := ConfigFile.new()
	assert_eq(config.load(PRESETS_PATH), OK, "export_presets.cfg loads")
	return config


func _option(preset: int, key: String) -> Variant:
	return _presets().get_value("preset.%d.options" % preset, key, null)


## There is an Android debug preset and an Android release preset, both for the Android platform.
func test_presets_exist() -> void:
	var config := _presets()
	assert_eq(config.get_value("preset.0", "name"), "Android Debug")
	assert_eq(config.get_value("preset.1", "name"), "Android Release")
	for index: int in [0, 1]:
		assert_eq(config.get_value("preset.%d" % index, "platform"), "Android")
		assert_eq(
			_option(index, "gradle_build/use_gradle_build"),
			true,
			"Gradle build, so the debug overlay applies"
		)
		assert_eq(_option(index, "permissions/internet"), true)
		assert_eq(_option(index, "custom_template/debug"), "")
		assert_eq(_option(index, "custom_template/release"), "")


## The presets ship the generated server config, which is how the URL gets baked into the build.
func test_presets_include_baked_config() -> void:
	var config := _presets()
	for index: int in [0, 1]:
		var include_filter: String = config.get_value("preset.%d" % index, "include_filter")
		assert_true(include_filter.contains(ServerConfig.BAKED_PATH.trim_prefix("res://")))


## The presets pack the art credits, which the Credits screen reads (#517): a `.md` file is not
## exported unless named.
func test_presets_include_the_art_credits() -> void:
	var config := _presets()
	for index: int in [0, 1]:
		var include_filter: String = config.get_value("preset.%d" % index, "include_filter")
		var names: Array[String] = []
		for name in include_filter.split(","):
			names.append(name.strip_edges())
		assert_has(names, CreditsScreen.CREDITS_PATH.trim_prefix("res://"))
		assert_has(names, "credits/*")
		for path: String in [CreditsScreen.ANDROID_PATH, CreditsScreen.PLUGIN_NOTICE_PATH]:
			assert_eq(path.get_base_dir(), "res://credits", path)


## No keystore path, user or password is stored in the presets: the release key comes from
## environment variables.
func test_presets_hold_no_signing_secrets() -> void:
	var config := _presets()
	for index: int in [0, 1]:
		for key: String in [
			"keystore/debug",
			"keystore/debug_user",
			"keystore/debug_password",
			"keystore/release",
			"keystore/release_user",
			"keystore/release_password"
		]:
			assert_eq(
				config.get_value("preset.%d.options" % index, key),
				"",
				"%s is empty in preset %d" % [key, index]
			)


## Only the debug overlay allows cleartext, and it is the only overlay file: a release export never
## gets it.
func test_cleartext_only_in_debug_overlay() -> void:
	var overlay := FileAccess.get_file_as_string(DEBUG_OVERLAY)
	assert_true(overlay.contains('android:usesCleartextTraffic="true"'))
	var overlay_dir := DirAccess.open("res://tools/android/overlay")
	assert_eq(
		Array(overlay_dir.get_directories()),
		["standardDebug"],
		"no overlay besides the debug variant"
	)
	assert_false(FileAccess.get_file_as_string(PRESETS_PATH).contains("Cleartext"))


## Both presets enable the Firebase Core and Messaging modules and leave Analytics and Crashlytics
## off, and neither packs google-services.json as a game file.
func test_presets_enable_only_core_and_messaging() -> void:
	for index: int in [0, 1]:
		assert_eq(_option(index, "firebase/enable_core"), true)
		assert_eq(_option(index, "firebase/enable_messaging"), true)
		assert_eq(_option(index, "firebase/enable_analytics"), false)
		assert_eq(_option(index, "firebase/enable_crashlytics"), false)
		var excluded: String = _presets().get_value("preset.%d" % index, "exclude_filter")
		assert_true(excluded.contains("google-services.json"))


## The push plugin's export script is enabled in the project; without it a build has no push.
func test_push_plugin_is_enabled() -> void:
	var enabled: PackedStringArray = ProjectSettings.get_setting("editor_plugins/enabled")
	assert_true(enabled.has("res://addons/godotx_firebase/plugin.cfg"))


## The vendored copy is what was pinned: every file in SHA256SUMS matches, the Core and Messaging
## libraries and every addon file Godot loads are listed, and no other module is vendored.
func test_vendored_plugin_matches_its_checksums() -> void:
	var sums := FileAccess.get_file_as_string(VENDOR_DIR + "/SHA256SUMS").strip_edges()
	var listed: Array[String] = []
	for line: String in sums.split("\n"):
		var parts := line.strip_edges().split(" *")
		var path := (VENDOR_DIR + "/" + parts[1]).simplify_path()
		assert_eq(FileAccess.get_sha256(path), parts[0], parts[1])
		listed.append(parts[1])
	for module: String in ["firebase_core", "firebase_messaging"]:
		for variant: String in ["debug", "release"]:
			assert_true(listed.has("android/%s/%s.%s.aar" % [module, module, variant]))
	for file: String in DirAccess.get_files_at("res://addons/godotx_firebase"):
		if not file.ends_with(".uid"):
			assert_true(listed.has("../../../addons/godotx_firebase/" + file), file)
	var modules := Array(DirAccess.open(VENDOR_DIR + "/android").get_directories())
	modules.sort()
	assert_eq(modules, ["firebase_core", "firebase_messaging"])
