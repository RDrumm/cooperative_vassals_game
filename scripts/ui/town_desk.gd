class_name TownDesk
extends RefCounted
## What the game screen does for its `TownPanel` (#504): sends the panel's commands and gives the
## panel the height it needs to show whole.

const LOST_TEXT := "%s The change may not have been made."

## True while a command is on its way.
var sending: bool = false

var _screen: GameScreen


func _init(screen: GameScreen) -> void:
	_screen = screen


## Sets how often a town's line asks the hold for its good.
func set_request(space: String, good: String, hours: int) -> void:
	var commands := _screen.service.towns
	await _run(commands.set_request.bind(_screen.entry.game_id, space, good, hours))


## Disables a town's line, or lets it work again.
func set_line_disabled(space: String, good: String, disabled: bool) -> void:
	var commands := _screen.service.towns
	await _run(commands.set_line_disabled.bind(_screen.entry.game_id, space, good, disabled))


## Splits the height between the map and what is below it. The inbox and the lists take a third; a
## town's panel takes what it needs to show whole, leaving a strip of map. A damaged town's tap also
## asks about its repair over the map: the map then keeps that in reach and the panel scrolls.
func share_height() -> void:
	var below := _screen._below
	var bar := _screen._order_bar
	var map_share := GameScreen.MAP_STRETCH
	var below_share := 1.0
	var height := _screen._map.size.y + below.size.y
	if _screen._town_panel.visible and height > GameScreen.TOWN_MAP_STRIP:
		var strip := _screen._repair_strip
		var map_needed := GameScreen.TOWN_MAP_STRIP
		if strip.visible:
			map_needed = maxf(map_needed, strip.offset_top + strip.get_combined_minimum_size().y)
		var needed := _screen._town_panel.get_combined_minimum_size().y
		if bar.get_parent() == below and bar.visible:
			needed += bar.get_combined_minimum_size().y
		below_share = clampf(height - map_needed, TouchLayout.MIN_TOUCH_SIZE, needed)
		map_share = height - below_share
	_screen._map.size_flags_stretch_ratio = map_share
	below.size_flags_stretch_ratio = below_share


## Runs one town command; the next view shows what it did.
func _run(command: Callable) -> void:
	var panel := _screen._town_panel
	if sending or _screen._removed or _screen._poller.view == null:
		return
	sending = true
	panel.set_busy(true)
	_screen._status_label.text = "Sending..."
	var result: ApiResult = await command.call()
	if not is_instance_valid(_screen) or not _screen.is_inside_tree():
		return
	sending = false
	if _screen._removed:
		return
	_screen._poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_screen._banner.observe(result)
	if result.ok:
		_screen._status_label.text = ""
		_screen.refresh_now()
	else:
		var message := result.error_message
		_screen._status_label.text = LOST_TEXT % message if lost else message
	panel.set_busy(false)
	if not result.ok:
		# The control goes back to what the server last said. After a success it keeps the choice:
		# the view at hand is older than it.
		panel.show_view(_screen._poller.view)
