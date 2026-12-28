extends GutTest
## Covers the map version (#341): a view carries a tag for its spaces and terrain, the client sends
## the tag it holds (`map=`), and a view that leaves both out takes them from the held view. The
## base body is the golden server view in tests/contract/.

const GOLDEN := "res://tests/contract/view_seat0.json"
const STORE_PATH := "user://test_view_map_version.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	assert_true(parsed is Dictionary, "the golden view loads")
	var body: Dictionary = parsed
	return body


## The golden body as the server sends it when the client named the map version it holds.
func _trimmed() -> Dictionary:
	var body := _golden()
	var map_dict: Dictionary = body["map"]
	map_dict.erase("spaces")
	map_dict.erase("terrain")
	map_dict.erase("deposits")
	return body


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


## The golden view names its map version, and the parsed view keeps it.
func test_version_is_parsed() -> void:
	var view := GameView.parse(_golden())
	assert_not_null(view)
	assert_ne(view.map_version, "")


## A trimmed view takes its spaces, terrain and deposits from the held view and everything else
## from the body.
func test_trimmed_view_takes_spaces_and_terrain_from_the_held_view() -> void:
	var held := GameView.parse(_golden())
	var body := _trimmed()
	body["revision"] = held.revision + 1
	var view := GameView.parse(body, held)
	assert_not_null(view)
	assert_eq(view.spaces, held.spaces)
	assert_eq(view.terrain, held.terrain)
	assert_false(held.deposits.is_empty())
	assert_eq(view.deposits, held.deposits)
	assert_eq(view.revision, held.revision + 1)
	assert_eq(view.edges.size(), held.edges.size())
	assert_ne(view.spaces.size(), 0)


## The view does not share its arrays with the held one, so a later change to one leaves the other.
func test_trimmed_view_does_not_share_the_held_views_spaces() -> void:
	var held := GameView.parse(_golden())
	var view := GameView.parse(_trimmed(), held)
	view.spaces.append("extra")
	view.terrain["extra"] = "open"
	assert_false(held.spaces.has("extra"))
	assert_false(held.terrain.has("extra"))


## A trimmed view is unusable with no held view, with a different map version, or with no version.
func test_trimmed_view_is_rejected_without_a_matching_held_view() -> void:
	var held := GameView.parse(_golden())
	assert_null(GameView.parse(_trimmed()), "nothing held")
	held.map_version = "other"
	assert_null(GameView.parse(_trimmed(), held), "another map")
	var body := _trimmed()
	var map_dict: Dictionary = body["map"]
	map_dict.erase("version")
	held.map_version = ""
	assert_null(GameView.parse(body, held), "no version named")


## A body with only one of spaces, terrain and deposits, or a version of the wrong type,
## is rejected.
func test_half_trimmed_or_mistyped_version_is_rejected() -> void:
	var held := GameView.parse(_golden())
	var only_spaces := _trimmed()
	var spaces_map: Dictionary = only_spaces["map"]
	spaces_map["spaces"] = ["0,0"]
	assert_null(GameView.parse(only_spaces, held))
	var only_terrain := _trimmed()
	var terrain_map: Dictionary = only_terrain["map"]
	terrain_map["terrain"] = { }
	assert_null(GameView.parse(only_terrain, held))
	var only_deposits := _trimmed()
	var deposits_map: Dictionary = only_deposits["map"]
	deposits_map["deposits"] = { }
	assert_null(GameView.parse(only_deposits, held))
	for bad: Variant in [5, "", true]:
		var body := _golden()
		var map_dict: Dictionary = body["map"]
		map_dict["version"] = bad
		assert_null(GameView.parse(body), "version %s" % str(bad))


## A body with no version at all (an older server) still parses with its spaces and terrain.
func test_a_view_without_a_version_still_parses() -> void:
	var body := _golden()
	var map_dict: Dictionary = body["map"]
	map_dict.erase("version")
	var view := GameView.parse(body)
	assert_not_null(view)
	assert_eq(view.map_version, "")


## fetch_view asks with the held view's map version next to `since`, and with neither when none
## is held.
func test_fetch_view_sends_the_held_map_version() -> void:
	var held := GameView.parse(_golden())
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, _trimmed()))
	var answer := await _service(api).fetch_view("g1", held.revision, held)
	var asked := "/games/g1/view?since=%d&map=%s" % [held.revision, held.map_version]
	assert_eq(api.calls[0]["path"], asked)
	var view: GameView = answer["view"]
	assert_not_null(view)
	assert_eq(view.spaces, held.spaces)
	var api2 := FakeApiClient.new()
	api2.queue(ApiResult.success(200, _golden()))
	await _service(api2).fetch_view("g1")
	assert_eq(api2.calls[0]["path"], "/games/g1/view")


## The poller keeps asking with the version it holds; a trimmed answer keeps the map on its view.
func test_poller_keeps_the_map_across_trimmed_views() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, _golden()))
	var next := _trimmed()
	next["revision"] = int(next["revision"]) + 1
	api.queue(ApiResult.success(200, next))
	var poller := ViewPoller.new(_service(api), "g1", ServerClock.new(), func() -> int: return 0)
	await poller.refresh()
	var first := poller.view
	await poller.refresh()
	var asked := "/games/g1/view?since=%d&map=%s" % [first.revision, first.map_version]
	assert_eq(api.calls[1]["path"], asked)
	assert_ne(poller.view, first)
	assert_eq(poller.view.revision, first.revision + 1)
	assert_eq(poller.view.terrain, first.terrain)


## A map version in another format than the server's (lowercase hex, 1 to 64 characters) is not sent
## back, so the request carries only `since`.
func test_fetch_view_does_not_send_a_malformed_map_version() -> void:
	for bad: String in ["ABCDEF", "12 34", "x1", "a/b", "a".repeat(65)]:
		var held := GameView.parse(_golden())
		held.map_version = bad
		var api := FakeApiClient.new()
		api.queue(ApiResult.success(200, _golden()))
		await _service(api).fetch_view("g1", 4, held)
		assert_eq(api.calls[0]["path"], "/games/g1/view?since=4", bad)
	var edge := GameView.parse(_golden())
	edge.map_version = "a".repeat(64)
	var api2 := FakeApiClient.new()
	api2.queue(ApiResult.success(200, _golden()))
	await _service(api2).fetch_view("g1", 4, edge)
	assert_eq(api2.calls[0]["path"], "/games/g1/view?since=4&map=%s" % edge.map_version)
