class_name HoldDesk
extends RefCounted
## What the game screen does for its `HoldPanel` (#508): opens and closes it with the header's
## "Recruit" button (#588), keeps it up to date and sends its commands.

const RECRUIT_TEXT := "Recruit"
const QUEUED_TEXT := "%s added to the training queue."
const CANCELLED_TEXT := "Training cancelled."
const LOST_TEXT := "%s The change may not have been made."

var panel := HoldPanel.new()
## In the header, beside "Build"; pressed while the panel is open, whatever closed it.
var button := Button.new()
## True while a command is on its way.
var sending: bool = false

var _screen: GameScreen


func _init(screen: GameScreen) -> void:
	_screen = screen
	panel.train_pressed.connect(train)
	panel.cancel_pressed.connect(cancel)
	panel.visibility_changed.connect(func() -> void: button.set_pressed_no_signal(panel.visible))
	button.text = RECRUIT_TEXT
	button.toggle_mode = true
	button.toggled.connect(_on_toggled)
	_screen._build_button.add_sibling(TouchLayout.touch_sized(button))


func open(view: GameView) -> void:
	var now := 0 if view == null else _screen._poller.game_now_ms(view)
	panel.open(view, now)
	panel.set_busy(sending)


## Like the other header buttons, opening closes the inbox, the lists and a town's panel.
func _on_toggled(pressed: bool) -> void:
	if pressed:
		_screen._close_tap_panels()
		for other: Button in [
			_screen._seats_button,
			_screen._fights_button,
			_screen._supply_button,
			_screen._build_button,
		]:
			other.button_pressed = false
		_screen.set_inbox_collapsed(true)
		open(_screen._poller.view)
	else:
		panel.close()
	_screen._show_panels()


## Shows a fresh view and settles the adds it answers.
func show_view(view: GameView) -> void:
	_screen.service.training.settle(_screen.entry.game_id, view)
	panel.show_view(view, _screen._poller.game_now_ms(view))


## Queues a unit of `kind` at the hold.
func train(kind: String) -> void:
	var view := _screen._poller.view
	if view == null:
		return
	var commands := _screen.service.training
	var now := _screen._poller.game_now_ms(view)
	var command := commands.add.bind(_screen.entry.game_id, kind, view, now)
	await _run(command, QUEUED_TEXT % HoldPanel.unit_name(kind))


## Takes a unit out of the queue; the server gives its whole cost back.
func cancel(job_id: String) -> void:
	var commands := _screen.service.training
	await _run(commands.cancel.bind(_screen.entry.game_id, job_id), CANCELLED_TEXT)


## Runs one command; `sent_text` is the status line once the server has accepted it. A refused one
## is followed by a fresh view too, since the supply or the queue may have changed under it.
func _run(command: Callable, sent_text: String) -> void:
	if sending or _screen._removed:
		return
	sending = true
	panel.set_busy(true)
	_screen._status_label.text = "Sending..."
	var result: ApiResult = await command.call()
	if not is_instance_valid(_screen) or not _screen.is_inside_tree():
		return
	sending = false
	panel.set_busy(false)
	if _screen._removed:
		return
	# The status line now holds the command's outcome, so an accepted poll must not clear it.
	_screen._poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_screen._banner.observe(result)
	if result.ok:
		_screen._status_label.text = sent_text
	else:
		var message := result.error_message
		_screen._status_label.text = LOST_TEXT % message if lost else message
	if not lost:
		_screen.refresh_now()
