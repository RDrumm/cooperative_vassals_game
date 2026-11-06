class_name ServerConfig
extends RefCounted
## Where the server is. Order: the `CV_SERVER_URL` environment variable, then the project setting
## `cooperative_vassals/server_url`, then the local default. The default uses `127.0.0.1`, not
## `localhost`, because `localhost` can hang in Godot when it resolves to IPv6.

const DEFAULT_URL := "http://127.0.0.1:3000"
const ENV_NAME := "CV_SERVER_URL"
const SETTING_NAME := "cooperative_vassals/server_url"


## Picks the first non-empty value, trimmed; pure so it can be tested.
static func choose(env_value: String, setting_value: String) -> String:
	var from_env := env_value.strip_edges()
	if not from_env.is_empty():
		return from_env
	var from_setting := setting_value.strip_edges()
	if not from_setting.is_empty():
		return from_setting
	return DEFAULT_URL


static func resolve() -> String:
	var setting := str(ProjectSettings.get_setting(SETTING_NAME, ""))
	return choose(OS.get_environment(ENV_NAME), setting)
