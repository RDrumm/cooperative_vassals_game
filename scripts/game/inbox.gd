class_name Inbox
extends RefCounted
## What the message lists show, built from a view. Received messages are the delivered ones for this
## seat; sent messages are this seat's own, "dispatched" until the seat learns of the delivery.

const STATE_DISPATCHED := "dispatched"
const STATE_DELIVERED := "delivered"


## Delivered messages for this seat, newest delivery first.
static func received(view: GameView) -> Array[GameView.Message]:
	var list: Array[GameView.Message] = []
	for message in view.messages:
		if message.to_seat == view.seat and message.is_delivered():
			list.append(message)
	list.sort_custom(
		func(a: GameView.Message, b: GameView.Message) -> bool: return a.delivered_at > b.delivered_at,
	)
	return list


## This seat's own messages, newest send first.
static func sent(view: GameView) -> Array[GameView.Message]:
	var list: Array[GameView.Message] = []
	for message in view.messages:
		if message.from_seat == view.seat:
			list.append(message)
	list.sort_custom(
		func(a: GameView.Message, b: GameView.Message) -> bool: return a.sent_at > b.sent_at,
	)
	return list


static func sent_state(message: GameView.Message) -> String:
	return STATE_DELIVERED if message.is_delivered() else STATE_DISPATCHED
