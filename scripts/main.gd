extends Control
## Entry scene: first-run screen until this device has an account, then the game picker and the
## game screen. The server address comes from `ServerConfig`. `--check-server` (after `--` on a
## desktop run) only calls `/health`, prints the result and exits; debug builds also show an
## on-screen check in a strip along the top. On a phone (#59) one UI unit is one dp and the screens
## are kept clear of the camera cutout, system bars and on-screen keyboard (`TouchLayout`).

var _session: Session
var _service: GameService
var _current: Control
var _overlay: Control
var _push: PushService
var _insets: ScreenInsets
## Counts resumes, so that only the newest one's wait reads the tapped notification.
var _resume: int = 0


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
	_push = PushService.for_device()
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


## A notification tapped while the app was in the background is read when the app comes back. On
## pause the keyboard is forgotten (#439), so none of its height is left over on return.
func _notification(what: int) -> void:
	if what == NOTIFICATION_APPLICATION_PAUSED:
		TouchLayout.forget_keyboard()
	if what == NOTIFICATION_APPLICATION_RESUMED and _push != null and _session.is_registered():
		_check_tap_after_resume()


## Reads the tap three frames after the resume. Not during the notification itself: no node can be
## added while the tree is sending it (found on the phone, #125). Not at once either (#403): the
## first frame's step holds the time the app was away, and a request's timeout timer counting it
## ends the request at once, so the game list was shown instead of the game. Two frames are enough
## when the notification comes between frames; the third covers one sent during a frame.
## Workaround for that engine behaviour. Remove when: a pinned Godot no longer counts the paused
## time toward a request's timeout (test_notification_tap.gd passes without the wait).
## A newer resume takes over: an older wait would read the tap in the first frame after it.
func _check_tap_after_resume() -> void:
	# Not `get_tree()`: the wait must also work for a `Main` outside the tree (tests).
	var tree := Engine.get_main_loop() as SceneTree
	_resume += 1
	var resume := _resume
	for frame in 3:
		await tree.process_frame
	if resume == _resume:
		_push.check_tap()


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


## Where the seen losses are saved: a file beside the seen messages, so tests that move the one
## move both.
func _seen_losses_path() -> String:
	return _seen_path().get_basename() + "_losses.json"


## Where the removed gravestones are saved (#454), beside the seen losses but apart from them.
func _removed_losses_path() -> String:
	return _seen_path().get_basename() + "_loss_marks.json"


func _show_first_run(notice: String) -> void:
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


## A tapped notification: open the game it names, if this account has a seat in it.
func _open_inbox(game_id: String) -> void:
	if not _session.is_registered():
		return
	var answer := await _service.list_games()
	# A rejected token has already brought back the first-run screen; keep it.
	if not _session.is_registered():
		return
	var games: Array[GameEntry] = answer["games"]
	for entry in games:
		if entry.game_id == game_id:
			_show_game(entry, true)
			return
	_show_picker()


func _show_picker() -> void:
	var screen := GamePickerScreen.new()
	screen.service = _service
	screen.game_selected.connect(_show_game)
	screen.games_listed.connect(_prune_seen)
	screen.show_sign_out = OS.is_debug_build()
	screen.sign_out_requested.connect(_sign_out)
	screen.credits_requested.connect(_show_credits)
	_swap_to(screen)


func _show_credits() -> void:
	var screen := CreditsScreen.new()
	screen.back_requested.connect(_show_picker)
	_swap_to(screen)


## Drops the saved seen ids of games this account no longer has.
func _prune_seen(game_ids: Array[String]) -> void:
	InboxSeen.prune(_seen_path(), _session.account_id, game_ids)
	SeenIds.prune(_seen_losses_path(), _session.account_id, game_ids)
	SeenIds.prune(_removed_losses_path(), _session.account_id, game_ids)


## Debug-only sign-out: the server forgets this device's push token (best effort) before the
## identity is forgotten; `identity_cleared` then shows the first-run screen.
func _sign_out() -> void:
	await _session.sign_out(_push.device_token())


## `inbox_expanded` is true when the player came for the messages (a tapped notification).
func _show_game(entry: GameEntry, inbox_expanded: bool = false) -> void:
	var screen := GameScreen.new()
	screen.service = _service
	screen.entry = entry
	screen.start_inbox_expanded = inbox_expanded
	screen.inbox_seen = InboxSeen.new(_seen_path(), _session.account_id, entry.game_id)
	screen.loss_seen = SeenIds.new(_seen_losses_path(), _session.account_id, entry.game_id)
	screen.loss_removed = SeenIds.new(_removed_losses_path(), _session.account_id, entry.game_id)
	screen.back_requested.connect(_show_picker)
	_swap_to(screen)


func _swap_to(next: Control) -> void:
	if _current != null:
		_current.queue_free()
	_current = next
	add_child(next)
	if _overlay != null:
		move_child(_overlay, -1)
	_fit_screen()
