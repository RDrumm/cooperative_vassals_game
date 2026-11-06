extends Control
## Entry scene: first-run screen until this device has an account, then the game picker and the
## game screen. The server address comes from `ServerConfig`.

var _session: Session
var _service: GameService
var _current: Control


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	_session = Session.new(HttpApiClient.new(self, ServerConfig.resolve()), SessionStore.new())
	_service = GameService.new(_session)
	_session.identity_cleared.connect(_show_first_run)
	_session.load_saved()
	if _session.is_registered():
		_show_picker()
	else:
		_show_first_run("")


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
