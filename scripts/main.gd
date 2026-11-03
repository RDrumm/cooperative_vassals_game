extends Control
## Entry scene: shows the first-run screen until this device has an account.

## Local development server. Set the `CV_SERVER_URL` environment variable to use another one.
const DEFAULT_SERVER_URL := "http://127.0.0.1:3000"
const SERVER_URL_ENV := "CV_SERVER_URL"

var _session: Session
var _current: Control


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var server_url := OS.get_environment(SERVER_URL_ENV)
	if server_url.is_empty():
		server_url = DEFAULT_SERVER_URL
	_session = Session.new(HttpApiClient.new(self, server_url), SessionStore.new())
	_session.identity_cleared.connect(_show_first_run)
	_session.load_saved()
	if _session.is_registered():
		_show_home()
	else:
		_show_first_run("")


func _show_first_run(notice: String) -> void:
	var screen := FirstRunScreen.new()
	screen.session = _session
	screen.notice = notice
	screen.registered.connect(_show_home)
	_swap_to(screen)


func _show_home() -> void:
	var label := Label.new()
	label.text = "Signed in."
	label.set_anchors_and_offsets_preset(Control.PRESET_CENTER)
	_swap_to(label)


func _swap_to(next: Control) -> void:
	if _current != null:
		_current.queue_free()
	_current = next
	add_child(next)
