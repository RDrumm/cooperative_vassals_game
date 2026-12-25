extends Control
## Entry scene: first-run screen until this device has an account, then the game picker and the
## game screen. The server address comes from `ServerConfig`. `--check-server` (after `--` on a
## desktop run) only calls `/health`, prints the result and exits; debug builds also show an
## on-screen check in a strip along the top. On a phone (#59) one UI unit is one dp and the screens
## are kept clear of the camera cutout, system bars and on-screen keyboard (`TouchLayout`).

## Seconds waited before each further try when a tapped notification's game list cannot be fetched.
## The first request after the app comes back can fail before the network is usable again (#403).
var tap_retry_delays: Array[float] = [0.5, 1.0, 2.0, 4.0]

var _session: Session
var _service: GameService
var _current: Control
var _overlay: Control
var _push: PushService
var _insets: ScreenInsets
## Counts what outdates a tapped notification still being opened: a newer tap, or the player
## going somewhere else.
var _tap: int = 0


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	if TouchLayout.is_phone():
		_insets = ScreenInsets.new()
		_fit_phone_window()
		get_window().size_changed.connect(_fit_phone_window)
	else:
		set_process(false)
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
	_session = Session.new(client, _new_store(url))
	_service = GameService.new(_session)
	_session.identity_cleared.connect(_show_first_run)
	_session.load_saved()
	_push = _new_push()
	_push.token_received.connect(_register_device)
	_push.inbox_requested.connect(_open_inbox)
	_push.forget_token_on_clear(_session)
	if _session.is_registered():
		_start_push()
		_show_picker()
	else:
		_show_first_run("")
	if OS.is_debug_build():
		var overlay := ServerCheckOverlay.new()
		overlay.check = check
		add_child(overlay)
		_overlay = overlay
		overlay.resized.connect(_fit_screen)
		_fit_screen()


## A notification tapped while the app was in the background is read when the app comes back. The
## read is deferred: while the tree is still sending this notification no node can be added, so the
## game could neither be requested nor shown (found on the phone, #125).
func _notification(what: int) -> void:
	# Temporary logging (every "DIAG403" line). Remove when: the cause of #403 is seen on a phone (#403).
	if what == NOTIFICATION_APPLICATION_RESUMED:
		_diag("resumed, screen=%s" % _diag_screen())
	if what == NOTIFICATION_APPLICATION_PAUSED:
		_diag("paused, screen=%s" % _diag_screen())
	if what == NOTIFICATION_APPLICATION_RESUMED and _push != null and _session.is_registered():
		_push.check_tap.call_deferred()


## Phone only, at start and on each window size change: dp scaling and a fresh safe area.
func _fit_phone_window() -> void:
	TouchLayout.fit_phone_window(get_window())
	_insets.window_changed()


## Phone only: keeps every screen clear of the cutout, system bars and on-screen keyboard. The
## keyboard has no signal, so its height is read each frame; the safe area is cached.
func _process(_delta: float) -> void:
	var window := get_window()
	var clear := _insets.current(
		Rect2i(window.position, window.size),
		TouchLayout.keyboard_height(),
		get_viewport_rect().size,
	)
	TouchLayout.apply_insets(self, clear)


## Puts the current screen below the debug overlay strip, so the strip never covers a button.
func _fit_screen() -> void:
	if _current != null and _overlay != null:
		TouchLayout.below_strip(_current, _overlay)


## Plain http to a non-local host is allowed only in a debug build (a phone on the home network); a
## release build keeps
## the https-or-this-machine rule here, and Android's release export refuses cleartext as well.
func _new_client(url: String) -> HttpApiClient:
	return HttpApiClient.for_build(self, url, OS.is_debug_build())


## Where the identity is saved. Tests override it, so they never open this device's own file.
func _new_store(url: String) -> SessionStore:
	return SessionStore.new(url)


## Where the seen message ids are saved. Tests override it, like `_new_store`.
func _seen_path() -> String:
	return InboxSeen.DEFAULT_PATH


## The push service. Tests override it, to stand in for the plugin and the tapped intent.
func _new_push() -> PushService:
	return PushService.for_device()


func _show_first_run(notice: String) -> void:
	_tap += 1
	var screen := FirstRunScreen.new()
	screen.session = _session
	screen.notice = notice
	screen.registered.connect(_on_registered)
	_swap_to(screen)


func _on_registered() -> void:
	_start_push()
	_show_picker()


## Starts push once an account exists: the service asks for the permission and, once granted, hands
## over the token (sent to the server).
func _start_push() -> void:
	_push.start()


func _register_device(device_token: String) -> void:
	if _session.is_registered():
		await DeviceRegistration.register(_session, device_token)


## A tapped notification: open the game it names, if this account has a seat in it. A list
## request that may get through later is tried again, with the current screen left as it is.
func _open_inbox(game_id: String) -> void:
	if not _session.is_registered():
		return
	_tap += 1
	var tap := _tap
	var started := Time.get_ticks_msec()
	_diag("tap %d starts, screen=%s" % [tap, _diag_screen()])
	var answer := await _service.list_games()
	_diag_answer(tap, answer, started)
	for delay in tap_retry_delays:
		var result: ApiResult = answer["result"]
		if tap != _tap or not result.is_retryable():
			break
		await get_tree().create_timer(delay).timeout
		if tap != _tap:
			return
		answer = await _service.list_games()
		_diag_answer(tap, answer, started)
	# Also covers a rejected token, which has already brought back the first-run screen.
	if tap != _tap:
		_diag("tap %d cancelled" % tap)
		return
	var games: Array[GameEntry] = answer["games"]
	for entry in games:
		if entry.game_id == game_id:
			_show_game(entry, true)
			return
	_show_picker()


func _diag(text: String) -> void:
	print("DIAG403 %d %s" % [Time.get_ticks_msec(), text])


func _diag_screen() -> String:
	if _current is GameScreen:
		return "game"
	if _current is GamePickerScreen:
		return "list"
	return "other"


func _diag_answer(tap: int, answer: Dictionary, started: int) -> void:
	var result: ApiResult = answer["result"]
	var games: Array = answer["games"]
	_diag(
		"tap %d list answer after %d ms: ok=%s status=%d kind=%s code=%s games=%d" % [
			tap,
			Time.get_ticks_msec() - started,
			result.ok,
			result.status,
			result.kind,
			result.error_code,
			games.size(),
		]
	)


func _show_picker() -> void:
	_diag("showing the game list")
	var screen := GamePickerScreen.new()
	screen.service = _service
	screen.game_selected.connect(_on_game_picked)
	screen.games_listed.connect(_prune_seen)
	screen.show_sign_out = OS.is_debug_build()
	screen.sign_out_requested.connect(_sign_out)
	_swap_to(screen)


func _on_game_picked(entry: GameEntry) -> void:
	_tap += 1
	_show_game(entry)


func _on_back_requested() -> void:
	_tap += 1
	_show_picker()


## Drops the saved seen ids of games this account no longer has.
func _prune_seen(game_ids: Array[String]) -> void:
	InboxSeen.prune(_seen_path(), _session.account_id, game_ids)


## Debug-only sign-out: the server forgets this device's push token (best effort) before the
## identity is forgotten; `identity_cleared` then shows the first-run screen.
func _sign_out() -> void:
	await _session.sign_out(_push.device_token())


## `inbox_expanded` is true when the player came for the messages (a tapped notification).
func _show_game(entry: GameEntry, inbox_expanded: bool = false) -> void:
	_diag("showing a game, inbox expanded=%s" % inbox_expanded)
	var screen := GameScreen.new()
	screen.service = _service
	screen.entry = entry
	screen.start_inbox_expanded = inbox_expanded
	screen.inbox_seen = InboxSeen.new(_seen_path(), _session.account_id, entry.game_id)
	screen.back_requested.connect(_on_back_requested)
	_swap_to(screen)


func _swap_to(next: Control) -> void:
	if _current != null:
		_current.queue_free()
	_current = next
	add_child(next)
	if _overlay != null:
		move_child(_overlay, -1)
	_fit_screen()
