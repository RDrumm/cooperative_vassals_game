class_name HoldDesk
extends RefCounted
## What the game screen does for its `HoldPanel` (#508): keeps it up to date and sends its
## commands.

const QUEUED_TEXT := "%s added to the training queue."
const CANCELLED_TEXT := "Training cancelled."
const LOST_TEXT := "%s The change may not have been made."

var panel := HoldPanel.new()
## True while a command is on its way.
var sending: bool = false

var _screen: GameScreen


func _init(screen: GameScreen) -> void:
	_screen = screen
	panel.train_pressed.connect(train)
	panel.cancel_pressed.connect(cancel)


func open(view: GameView) -> void:
	panel.open(view, _now_ms(view))
	panel.set_busy(sending)


## Shows a fresh view and settles the adds it answers.
func show_view(view: GameView) -> void:
	_screen.service.training.settle(_screen.entry.game_id, view)
	panel.show_view(view, _now_ms(view))


## Queues a unit of `kind` at the hold.
func train(kind: String) -> void:
	var view := _screen._poller.view
	if view == null:
		return
	var commands := _screen.service.training
	var command := commands.add.bind(_screen.entry.game_id, kind, view.training.queue)
	await _run(command, QUEUED_TEXT % HoldPanel.unit_name(kind))


## Takes a unit out of the queue; the server gives its whole cost back.
func cancel(job_id: String) -> void:
	var commands := _screen.service.training
	await _run(commands.cancel.bind(_screen.entry.game_id, job_id), CANCELLED_TEXT)


func _now_ms(view: GameView) -> int:
	var clock := _screen._poller.clock
	return clock.now_ms(ServerClock.device_now_ms()) if clock.synced else view.server_time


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
