extends GutTest
## Covers MapView's idle bearer dots (how many there are and where they go in the own hold) and
## which space gets the own-hold outline.

const AREA := Rect2(4, 4, 352, 300)


func _bearer(state: String) -> GameView.OwnBearer:
	var bearer := GameView.OwnBearer.new()
	bearer.state = state
	return bearer


func _map(seat: int, states: Array[String]) -> MapView:
	var view := GameView.new()
	view.seat = seat
	view.spaces.assign(MapLayout.HEXES.keys())
	for state in states:
		view.own_bearers.append(_bearer(state))
	var map: MapView = autofree(MapView.new())
	map.view = view
	return map


## One dot per own bearer waiting at the hold, none for one in another state, in a centred row below
## the middle of the own hold's hex.
func test_one_dot_per_bearer_at_the_hold() -> void:
	var map := _map(1, ["at_hold", "travelling", "at_hold", "at_hold"])
	var radius := MapLayout.hex_size(AREA)
	var center := MapLayout.center_of(MapLayout.hold_for_seat(1), AREA)
	var positions := map.idle_bearer_positions(AREA, radius)
	assert_eq(positions.size(), 3)
	if positions.size() != 3:
		return
	var offsets: Array[float] = [-0.16, 0.0, 0.16]
	for index in 3:
		var expected := center + Vector2(offsets[index], 0.48) * radius
		assert_almost_eq(positions[index], expected, Vector2(0.01, 0.01), "dot %d" % index)


## No dots when no bearer waits at the hold, or when the view does not contain the own hold.
func test_no_dots_without_a_waiting_bearer_or_a_hold() -> void:
	var radius := MapLayout.hex_size(AREA)
	var away := _map(0, ["travelling"])
	assert_eq(away.idle_bearer_positions(AREA, radius).size(), 0, "none waiting")
	var no_hold := _map(0, ["at_hold"])
	no_hold.view.spaces.erase(MapLayout.hold_for_seat(0))
	assert_eq(no_hold.idle_bearer_positions(AREA, radius).size(), 0, "hold not in view")


## A travelling bearer is drawn only between hexes the client knows, so a generated map's bearers,
## whose ids are coordinates, are not piled up in the middle of an empty map.
func test_bearers_of_unknown_spaces_are_not_drawn() -> void:
	var travel := GameView.Travel.new()
	travel.from_space = "A_hold"
	travel.to_space = "a1"
	assert_true(MapView.draws_bearer(travel))
	travel.to_space = "-3,0"
	assert_false(MapView.draws_bearer(travel))
	travel.from_space = "-3,1"
	assert_false(MapView.draws_bearer(travel))


## The outline goes on the hold of the view's own seat, so each seat gets a different one.
func test_each_seat_has_its_own_hold_outlined() -> void:
	var holds: Array[String] = ["A_hold", "B_hold", "C_hold"]
	for seat in holds.size():
		var map := _map(seat, [])
		assert_eq(map.outlined_own_hold(), holds[seat], "seat %d" % seat)


## Nothing is outlined when the view does not contain the own hold, even if it has other holds.
func test_no_outline_without_the_own_hold_in_view() -> void:
	var map := _map(1, [])
	map.view.spaces.erase("B_hold")
	assert_eq(map.outlined_own_hold(), "")
