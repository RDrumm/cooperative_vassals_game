class_name BearerSummary
extends RefCounted
## Counts this seat's bearers waiting at their hold, from the view's own-bearer list. Bearers
## outside the seat's vision are absent from the view by design, so there is no total.

const STATE_AT_HOLD := "at_hold"


## How many of the view's own bearers are waiting at the hold (state `at_hold`).
static func at_hold_count(view: GameView) -> int:
	var count := 0
	for bearer in view.own_bearers:
		if bearer.state == STATE_AT_HOLD:
			count += 1
	return count


## The header line, for example "Bearers at hold: 2".
static func at_hold_text(view: GameView) -> String:
	return "Bearers at hold: %d" % at_hold_count(view)
