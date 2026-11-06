class_name MessageDraft
extends RefCounted
## The message being written. A refresh only ever updates which recipients are on offer; it never
## touches the text, and the recipient stays selected while it is still on offer.

var text: String = ""
var recipient: int = -1
var seats: Array[int] = []


## Sets the seats a message can go to. Returns true when the list or the selection changed.
func offer_recipients(p_seats: Array[int]) -> bool:
	var previous_recipient := recipient
	var changed := p_seats != seats
	seats = p_seats.duplicate()
	if not seats.has(recipient):
		recipient = seats[0] if not seats.is_empty() else -1
	return changed or recipient != previous_recipient


func can_send() -> bool:
	return recipient >= 0 and not text.strip_edges().is_empty()


## Called after the server accepted the message.
func clear_text() -> void:
	text = ""
