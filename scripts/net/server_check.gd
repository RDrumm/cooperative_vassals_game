class_name ServerCheck
extends RefCounted
## Calls `/health` on the server URL this build uses and reports the build label, the URL and the
## result. It runs from
## the `--check-server` command-line flag and from the on-screen check on a device. The URL may be
## `http://` or
## `https://`: the check does not care, only the client's own URL rules and the platform do.

const FLAG := "--check-server"
const HEALTH_PATH := "/health"

var _client: ApiClient
var _url: String
var _label: String


func _init(p_client: ApiClient, p_url: String, p_label: String) -> void:
	_client = p_client
	_url = p_url
	_label = p_label


## True when the command-line arguments (engine arguments, or the ones after `--`) ask for the
## check.
static func requested(args: PackedStringArray) -> bool:
	return args.has(FLAG)


## The three lines printed for a check; `detail` is what the server said or why it could not be
## reached.
static func format_report(label: String, url: String, ok: bool, detail: String) -> String:
	return "build: %s\nserver: %s\nresult: %s - %s" % [label, url, "OK" if ok else "FAILED", detail]


## What one `/health` answer means: ok only for a 2xx whose body says `status` is `ok`. Pure so it
## can be tested.
static func describe(result: ApiResult) -> Dictionary:
	if not result.ok:
		return { "ok": false, "detail": "%s (%s)" % [result.error_message, _failure_code(result)] }
	var status := str(result.body.get("status", ""))
	var version := str(result.body.get("version", "unknown"))
	if status != "ok":
		return { "ok": false, "detail": "the server answered but reported status '%s'" % status }
	return { "ok": true, "detail": "server is healthy (server version %s)" % version }


## Calls `/health` and returns `{"ok": bool, "report": String}`. Callers must `await` it.
func run() -> Dictionary:
	var result := await _client.send("GET", HEALTH_PATH)
	var verdict := describe(result)
	var ok: bool = verdict["ok"]
	var detail: String = verdict["detail"]
	return { "ok": ok, "report": format_report(_label, _url, ok, detail) }


## 0 for a healthy server, 1 otherwise: the process exit code of `--check-server`.
static func exit_code(ok: bool) -> int:
	return 0 if ok else 1


static func _failure_code(result: ApiResult) -> String:
	return result.error_code if result.status == 0 else "HTTP %d" % result.status
