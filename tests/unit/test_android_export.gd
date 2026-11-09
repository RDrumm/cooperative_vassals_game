extends GutTest
## Covers the committed Android export presets and the debug-only cleartext overlay: the presets
## build with Gradle, ship
## the baked server config, hold no signing secrets, and only the debug overlay turns cleartext on.
## The shell checks in
## `tools/android/` cover the same ground (and the built APK); this keeps the guarantee inside the
## GUT suite too.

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
