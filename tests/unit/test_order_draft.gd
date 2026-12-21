extends GutTest
## Covers the selection and confirm steps of OrderDraft (tap a unit's hex, tap a destination, then
## send or cancel) and the order row's texts. GameService.send_order is in
## test_game_service_orders.gd.


func _unit(id: String, kind: String, space: String) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.id = id
	unit.kind = kind
	unit.space = space
	return unit


## Own scouts u1 and u2 and soldier u3 at a1 / a1 / hub; an ally at b2 and an enemy at b1.
func _view() -> GameView:
	var view := GameView.new()
	view.own_units = [
		_unit("u1", "scout", "-2,0"), _unit("u2", "scout", "-2,0"), _unit("u3", "soldier", "0,0"),
	]
	view.ally_units = [_unit("ally", "scout", "1,-1")]
	var enemy := GameView.Enemy.new()
	enemy.id = "e1"
	enemy.space = "2,-2"
	view.enemies = [enemy]
	return view


## With nothing selected, only a space holding an own unit selects: allies, enemies, empty spaces,
## off-map taps and a missing view do nothing.
func test_only_own_units_can_be_selected() -> void:
	var view := _view()
	for space: String in ["1,-1", "2,-2", "0,1", ""]:
		var draft := OrderDraft.new()
		draft.tap(view, space)
		assert_false(draft.is_selecting(), "'%s'" % space)
		assert_eq(draft.prompt(view), "")
	var none := OrderDraft.new()
	none.tap(null, "-2,0")
	assert_false(none.is_selecting())


## The first tap selects the first own unit there, the next picks a destination, a further tap
## changes it, and only then can the order be sent.
func test_select_then_destination_then_change() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "0,0")
	assert_eq([draft.unit_id, draft.destination], ["u3", ""])
	assert_eq(draft.prompt(view), "Sld at 0,0: tap a destination")
	assert_false(draft.can_send(view))
	draft.tap(view, "2,-2")
	assert_eq(draft.prompt(view), "Send Sld to 2,-2?")
	assert_true(draft.can_send(view))
	draft.tap(view, "-2,0")
	assert_eq([draft.unit_id, draft.destination], ["u3", "-2,0"], "a tap on an own unit is a space")
	assert_eq(draft.prompt(view), "Send Sld to -2,0?")


## Tapping the selected unit's own space asks to stop it.
func test_own_space_means_stop() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "0,0")
	draft.tap(view, "0,0")
	assert_eq(draft.prompt(view), "Stop Sld at 0,0?")
	assert_true(draft.can_send(view))


## Units of one kind sharing a space are numbered; choosing another unit forgets the destination.
func test_choose_among_units_in_one_space() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "-2,0")
	assert_eq(draft.prompt(view), "Sct 1 at -2,0: tap a destination")
	draft.tap(view, "0,0")
	draft.choose("u2")
	assert_eq([draft.unit_id, draft.destination], ["u2", ""])
	assert_eq(draft.prompt(view), "Sct 2 at -2,0: tap a destination")


## Cancel forgets the selection and the destination.
func test_cancel() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "0,0")
	draft.tap(view, "2,-2")
	draft.cancel()
	assert_eq([draft.unit_id, draft.destination], ["", ""])
	assert_false(draft.can_send(view))


## While an order is being sent, taps, choosing, cancelling and a view without the unit change
## nothing, and it cannot be sent a second time.
func test_locked_while_sending() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "0,0")
	draft.tap(view, "2,-2")
	draft.sending = true
	draft.tap(view, "0,1")
	draft.choose("u1")
	draft.cancel()
	draft.sync(GameView.new())
	assert_eq([draft.unit_id, draft.destination], ["u3", "2,-2"])
	assert_false(draft.can_send(view))


## A new view keeps the selection while it still has the unit, wherever it moved to, and drops it
## when the unit is gone.
func test_sync_with_a_new_view() -> void:
	var draft := OrderDraft.new()
	draft.tap(_view(), "0,0")
	draft.tap(_view(), "1,-1")
	var moved := _view()
	moved.own_units[2].space = "1,-1"
	draft.sync(moved)
	assert_eq(draft.unit_id, "u3")
	assert_eq(draft.prompt(moved), "Stop Sld at 1,-1?", "it reached the destination")
	draft.sync(GameView.new())
	assert_false(draft.is_selecting())


## The order row names a hold, town, market or capital instead of its hex id.
func test_prompt_names_places() -> void:
	var view := _view()
	view.holds = { 0: "0,0" }
	view.market = "2,-2"
	var draft := OrderDraft.new()
	draft.tap(view, "0,0")
	assert_eq(draft.prompt(view), "Sld at your hold: tap a destination")
	draft.tap(view, "2,-2")
	assert_eq(draft.prompt(view), "Send Sld to the market?")
	draft.tap(view, "0,0")
	assert_eq(draft.prompt(view), "Stop Sld at your hold?")
