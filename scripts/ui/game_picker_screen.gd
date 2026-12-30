class_name GamePickerScreen
extends Control
## Lists the games this account has a seat in, then those it was removed from, and takes an invite
## code to claim a frozen seat in a game (#304). The UI is built in code; the loading lives in
## `GameService`. The column fits a 360-unit (dp) wide phone in portrait, with touch-sized buttons
## (#59). The column fills the screen height: the game list scrolls in the space between the title
## and the bottom buttons, so every game, Reload and the debug Sign out stay reachable however many
## games there are (#165). "Credits" asks for the credits screen (#517).
## Network loss (#42): when the list cannot be loaded because the server cannot be reached, a
## `ConnectionBanner` shows and the picker asks again every `retry_interval` seconds until a load
## gets through, which hides the banner. Reload still works at any time. The list on screen is
## replaced only by a successful load, so the last list stays while offline, and automatic reloads
## do not flash "Loading...". Only the newest load's answer counts: a generation counter drops an
## older answer, so an overlapping Reload and automatic reload cannot let a stale failure win.

signal game_selected(entry: GameEntry)
## A load got the server's game list: the ids of the games this account has a seat in.
signal games_listed(game_ids: Array[String])
## The debug-only "Sign out" button was pressed.
signal sign_out_requested
## The "Credits" button was pressed.
signal credits_requested

const SIGN_OUT_TEXT := "Sign out (debug)"
const REMOVED_TEXT := "%s - You were removed"
const JOINED_TEXT := "You took over %s. Open the game above."
const JOIN_LOST_TEXT := "Not joined: %s Press Join again."

var service: GameService
## Shows the "Sign out" button. Only debug builds set it (`main.gd`); a release build never shows
## it, because a sign-out cannot be undone until account recovery exists (Milestone 10).
var show_sign_out: bool = false
## Seconds between automatic reloads while the server cannot be reached: the client's default poll
## interval, so an outage costs the server no more requests than a game screen polling at that
## default does.
var retry_interval: float = ClientConfig.refresh_interval_sec()

var _list: VBoxContainer
var _code_edit: LineEdit
var _join_button: Button
## True while a claim is on its way; Join stays off however the box is edited.
var _joining: bool = false
var _status_label: Label
var _banner: ConnectionBanner
var _loading: bool = false
var _generation: int = 0
var _retry_pending: bool = false
var _retry_elapsed: float = 0.0


func _ready() -> void:
	set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	GameTheme.apply(self, GamePalette.stone_menu())
	# Centres the column across the width and gives it the full height.
	var row := HBoxContainer.new()
	row.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	row.alignment = BoxContainer.ALIGNMENT_CENTER
	add_child(row)
	var column := VBoxContainer.new()
	column.custom_minimum_size = Vector2(320, 0)
	row.add_child(column)

	var title := Label.new()
	title.text = "Your games"
	title.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	column.add_child(title)

	_banner = ConnectionBanner.new()
	column.add_child(_banner)

	var scroll := ScrollContainer.new()
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.follow_focus = true
	column.add_child(scroll)
	_list = VBoxContainer.new()
	_list.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.add_child(_list)

	_status_label = Label.new()
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	column.add_child(_status_label)

	var join_row := HBoxContainer.new()
	column.add_child(join_row)
	_code_edit = LineEdit.new()
	_code_edit.placeholder_text = "Invite code"
	_code_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_code_edit.text_changed.connect(_on_code_changed)
	_code_edit.text_submitted.connect(_on_code_submitted)
	join_row.add_child(TouchLayout.touch_sized(_code_edit))
	_join_button = Button.new()
	_join_button.text = "Join"
	_join_button.theme_type_variation = GameTheme.MAIN_BUTTON
	_join_button.disabled = true
	_join_button.pressed.connect(join)
	join_row.add_child(TouchLayout.touch_sized(_join_button))

	var reload := Button.new()
	reload.text = "Reload"
	reload.pressed.connect(load_games)
	column.add_child(TouchLayout.touch_sized(reload))

	var credits := Button.new()
	credits.text = "Credits"
	credits.pressed.connect(credits_requested.emit)
	column.add_child(TouchLayout.touch_sized(credits))

	if show_sign_out:
		var sign_out := Button.new()
		sign_out.text = SIGN_OUT_TEXT
		sign_out.pressed.connect(_on_sign_out_pressed.bind(sign_out))
		column.add_child(TouchLayout.touch_sized(sign_out))
	load_games()


func _on_sign_out_pressed(button: Button) -> void:
	button.disabled = true
	sign_out_requested.emit()


func _on_code_changed(_value: String) -> void:
	_update_join_button()


func _on_code_submitted(_value: String) -> void:
	join()


func _update_join_button() -> void:
	_join_button.disabled = _joining or _code_edit.text.strip_edges().is_empty()


## Claims a frozen seat with the typed code. The code stays in the box unless the server accepts it.
func join() -> void:
	if _joining or _code_edit.text.strip_edges().is_empty():
		return
	_joining = true
	_update_join_button()
	_status_label.text = "Joining..."
	var result := await service.claim_seat(_code_edit.text)
	if not is_inside_tree():
		return
	_joining = false
	if result.ok:
		_code_edit.text = ""
		_update_join_button()
		var seat: int = int(result.body["seat"])
		load_games(false, JOINED_TEXT % GameEntry.seat_label(seat))
		return
	_update_join_button()
	if ConnectionBanner.is_connection_failure(result):
		_status_label.text = JOIN_LOST_TEXT % result.error_message
	else:
		_banner.observe(result)
		_status_label.text = result.error_message


## Counts down to the next automatic reload while one is pending.
func _process(delta: float) -> void:
	if not _retry_pending or _loading:
		return
	_retry_elapsed += delta
	if _retry_elapsed >= retry_interval:
		load_games(true)


## Loads the game list. `automatic` is true for a reload after network loss; it keeps the status
## line as it is instead of showing "Loading...". `notice` replaces the status line of a successful
## load.
func load_games(automatic: bool = false, notice: String = "") -> void:
	_generation += 1
	var generation := _generation
	_retry_pending = false
	_retry_elapsed = 0.0
	_loading = true
	if not automatic:
		_status_label.text = "Loading..."
	var answer := await service.list_games()
	if generation != _generation:
		return
	_loading = false
	if not is_inside_tree():
		return
	var result: ApiResult = answer["result"]
	if _banner.observe(result):
		_status_label.text = ""
		_retry_pending = true
		return
	if not result.ok:
		_status_label.text = result.error_message
		return
	for child in _list.get_children():
		child.queue_free()
	var games: Array[GameEntry] = []
	games.assign(answer["games"])
	var removed: Array[String] = []
	removed.assign(answer["removed"])
	# Only a body that really holds a list says which games are gone.
	if result.body.get("games") is Array:
		var ids: Array[String] = []
		for entry in games:
			ids.append(entry.game_id)
		games_listed.emit(ids)
	_status_label.text = notice
	if notice.is_empty() and games.is_empty() and removed.is_empty():
		_status_label.text = "You have no games yet."
	for entry in games:
		var button := Button.new()
		button.text = entry.list_text()
		# The line is wider than a phone, so it wraps.
		button.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		button.pressed.connect(game_selected.emit.bind(entry))
		# Lets a drag that starts on a game button reach the scroll, so a finger can scroll the list.
		button.mouse_filter = Control.MOUSE_FILTER_PASS
		_list.add_child(TouchLayout.touch_sized(button))
	for game_id in removed:
		var label := Label.new()
		label.text = REMOVED_TEXT % GameEntry.label_for(game_id)
		label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		_list.add_child(label)
