class_name SeatsPanel
extends VBoxContainer
## The game screen's "Seats" view (#304): the invite code for the host, the open kick votes with a
## "Vote yes" button, and a button per seat to start a vote, confirmed by a second press. It only
## reports presses; the game screen sends. The vote against the viewing seat is not listed here: the
## game screen shows it as a notice (`notice_text`). Buttons are rebuilt only when what they show
## changes, so a refresh cannot undo a half-made confirmation.

signal start_vote_pressed(target_seat: int)
signal vote_yes_pressed(vote_id: String)

const NOTICE_TEXT := "A vote to remove you is open: %d of %d yes."

var _view: GameView
var _seats: Array[int] = []
var _sending: bool = false
## The seat whose start button was pressed and now asks for confirmation, or -1.
var _confirming: int = -1
var _shown: String = ""


## The notice for a vote against the viewer's own seat, or "" when there is none.
static func notice_text(view: GameView) -> String:
	for vote in view.kick_votes:
		if vote.target == view.seat:
			return NOTICE_TEXT % [vote.yes, vote.needed]
	return ""


## The open votes against other seats.
static func other_votes(view: GameView) -> Array[GameView.KickVote]:
	var found: Array[GameView.KickVote] = []
	for vote in view.kick_votes:
		if vote.target != view.seat:
			found.append(vote)
	return found


## The seats of `seats` a vote can be started against: not frozen and with no open vote. A seat that
## never had a player is not known to the client; the server refuses a vote on it.
static func votable(view: GameView, seats: Array[int]) -> Array[int]:
	var taken: Array[int] = [view.seat]
	for frozen in view.frozen_seats:
		taken.append(frozen.seat)
	for vote in view.kick_votes:
		taken.append(vote.target)
	var found: Array[int] = []
	for seat in seats:
		if not taken.has(seat):
			found.append(seat)
	return found


## Shows `view`; `seats` are the other seats of the game. While `sending`, every button is off.
func show_view(view: GameView, seats: Array[int], sending: bool) -> void:
	_view = view
	_seats = seats
	_sending = sending
	_rebuild()


func _rebuild() -> void:
	if _view == null:
		return
	var candidates := votable(_view, _seats)
	if not candidates.has(_confirming):
		_confirming = -1
	var votes: Array = []
	for vote in other_votes(_view):
		votes.append([vote.vote_id, vote.target, vote.yes, vote.needed, vote.you_voted])
	var wanted := str([_view.is_host, _view.invite_code, votes, candidates, _confirming, _sending])
	if wanted == _shown:
		return
	_shown = wanted
	for child in get_children():
		remove_child(child)
		child.queue_free()
	if _view.is_host:
		var code := _view.invite_code
		_add_label("Invite code: %s" % (code if not code.is_empty() else "not available"))
	_add_label("Open votes" if not votes.is_empty() else "No open votes")
	for vote in other_votes(_view):
		var target := GameEntry.seat_label(vote.target)
		_add_label("Remove %s: %d of %d yes" % [target, vote.yes, vote.needed])
		if vote.you_voted:
			_add_label("You voted yes")
		else:
			_add_button(self, "Vote yes on %s" % target, vote_yes_pressed.emit.bind(vote.vote_id))
	for seat in candidates:
		var name_text := GameEntry.seat_label(seat)
		if seat != _confirming:
			_add_button(self, "Vote to remove %s" % name_text, _ask.bind(seat))
			continue
		_add_label("Start a vote to remove %s?" % name_text)
		var row := HBoxContainer.new()
		add_child(row)
		_add_button(row, "Start vote", _confirm.bind(seat))
		_add_button(row, "Cancel", _ask.bind(-1))


func _ask(seat: int) -> void:
	_confirming = seat
	_rebuild()


func _confirm(seat: int) -> void:
	_confirming = -1
	start_vote_pressed.emit(seat)
	_rebuild()


func _add_label(text: String) -> void:
	var label := Label.new()
	label.text = text
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(label)


func _add_button(parent: Control, text: String, action: Callable) -> void:
	var button := Button.new()
	button.text = text
	button.disabled = _sending
	button.pressed.connect(action)
	# Lets a drag that starts on a button reach the scroll.
	button.mouse_filter = Control.MOUSE_FILTER_PASS
	parent.add_child(TouchLayout.touch_sized(button))
