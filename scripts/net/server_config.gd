class_name ServerConfig
extends RefCounted
## Where the server is. Order: the `CV_SERVER_URL` environment variable, then the server URL baked
## into the build
## (`res://build_config.generated.cfg`, written at export time by `tools/android/`; an Android app
## has no
## environment variable), then the project setting `cooperative_vassals/server_url`, then the local
## default. The default
## uses `127.0.0.1`, not `localhost`, because `localhost` can hang in Godot when it resolves to
## IPv6.
##
## The URL is the only per-environment value: this class knows nothing about home networks, ports or
## addresses, so
## pointing a build at a hosted `https://` server is a change of that one URL.

const DEFAULT_URL := "http://127.0.0.1:3000"
const ENV_NAME := "CV_SERVER_URL"
const SETTING_NAME := "cooperative_vassals/server_url"
## Written by `tools/android/build_debug.sh`; git-ignored; shipped through the export preset's
## include filter.
const BAKED_PATH := "res://build_config.generated.cfg"
const BAKED_SECTION := "build"
const BAKED_URL_KEY := "server_url"
const BAKED_LABEL_KEY := "label"
## What `build_label` says when nothing was baked in (a desktop run from the editor).
const UNLABELED := "unlabeled (not an exported build)"

## Set once the stale-file warning has been printed, so a run says it once.
static var _warned_stale := false


## Picks the first non-empty value, trimmed; pure so it can be tested.
static func choose(env_value: String, baked_value: String, setting_value: String) -> String:
	for candidate: String in [env_value, baked_value, setting_value]:
		var trimmed := candidate.strip_edges()
		if not trimmed.is_empty():
			return trimmed
	return DEFAULT_URL


## One value from a baked build config file, or "" when the file or the key is missing or
## unreadable.
static func read_baked(key: String, path: String = BAKED_PATH) -> String:
	var config := ConfigFile.new()
	if config.load(path) != OK:
		return ""
	return str(config.get_value(BAKED_SECTION, key, "")).strip_edges()


## The URL this run uses. The names and the baked file path are parameters only so a test can use
## its own.
static func resolve(
		env_name: String = ENV_NAME,
		setting_name: String = SETTING_NAME,
		baked_path: String = BAKED_PATH,
) -> String:
	var setting := str(ProjectSettings.get_setting(setting_name, ""))
	_warn_if_stale(baked_path)
	return choose(OS.get_environment(env_name), read_baked(BAKED_URL_KEY, baked_path), setting)


## The label `tools/android/build_debug.sh` baked in (version, commit, build type, time), for
## `--check-server`.
static func build_label(path: String = BAKED_PATH) -> String:
	var label := read_baked(BAKED_LABEL_KEY, path)
	return label if not label.is_empty() else UNLABELED


## The warning for a baked config that exists in a run that is not an exported build, or ""
## when there is nothing to say. An exported build is expected to have the file; a desktop or
## editor run that finds it was most likely left by a killed `build_debug.sh` and is being
## redirected to the LAN URL inside it. Pure so it can be tested.
static func stale_warning(
		baked_exists: bool,
		is_exported: bool,
		path: String = BAKED_PATH,
) -> String:
	if not baked_exists or is_exported:
		return ""
	var text := "%s exists but this is not an exported build: it redirects this run "
	text += "to its server URL. A killed tools/android build left it; delete it."
	return text % path


static func _warn_if_stale(path: String) -> void:
	if _warned_stale:
		return
	var message := stale_warning(FileAccess.file_exists(path), OS.has_feature("template"), path)
	if not message.is_empty():
		_warned_stale = true
		push_warning(message)
