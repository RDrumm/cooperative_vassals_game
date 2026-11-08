extends Control
## Entry scene: first-run screen until this device has an account, then the game picker and the
## game screen. The server address comes from `ServerConfig`. `--check-server` (after `--` on a
## desktop run) only calls `/health`, prints the result and exits; debug builds also show an
## on-screen check in a corner.

var _session: Session
var _service: GameService
var _current: Control
var _overlay: Control


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var url := ServerConfig.resolve()
	var client := _new_client(url)
	var check := ServerCheck.new(client, url, ServerConfig.build_label())
	var args := OS.get_cmdline_args() + OS.get_cmdline_user_args()
	if ServerCheck.requested(args):
		var outcome := await check.run()
		var report: String = outcome["report"]
		var ok: bool = outcome["ok"]
		print(report)
		get_tree().quit(ServerCheck.exit_code(ok))
		return
	_session = Session.new(client, SessionStore.new())
	_service = GameService.new(_session)
	_session.identity_cleared.connect(_show_first_run)
	_session.load_saved()
	if _session.is_registered():
		_show_picker()
	else:
		_show_first_run("")
	if OS.is_debug_build():
		var overlay := ServerCheckOverlay.new()
		overlay.check = check
		add_child(overlay)
		_overlay = overlay


## Plain http to a non-local host is allowed only in a debug build (a phone on the home network); a
## release build keeps
## the https-or-this-machine rule here, and Android's release export refuses cleartext as well.
func _new_client(url: String) -> HttpApiClient:
	var client := HttpApiClient.new(self, url)
	client.allow_cleartext = OS.is_debug_build()
	return client


func _show_first_run(notice: String) -> void:
	var screen := FirstRunScreen.new()
	screen.session = _session
	screen.notice = notice
	screen.registered.connect(_show_picker)
	_swap_to(screen)


func _show_picker() -> void:
	var screen := GamePickerScreen.new()
	screen.service = _service
	screen.game_selected.connect(_show_game)
	_swap_to(screen)


func _show_game(entry: GameEntry) -> void:
	var screen := GameScreen.new()
	screen.service = _service
	screen.entry = entry
	screen.back_requested.connect(_show_picker)
	_swap_to(screen)


func _swap_to(next: Control) -> void:
	if _current != null:
		_current.queue_free()
	_current = next
	add_child(next)
	if _overlay != null:
		move_child(_overlay, -1)
