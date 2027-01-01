class_name TownDesk
extends RefCounted
## What the game screen does for its `TownPanel` (#504): opens it for a tapped town, sends its
## commands, and gives it or the "Recruit" button's `HoldPanel` (#508, #588) its height.

const LOST_TEXT := "%s The change may not have been made."
## The part of the screen's height the hold's panel takes, while there is room for it. Not a part of
## what it shares with the map, and not what it shows: either would move its Train buttons (#588).
const RECRUIT_SHARE := 0.4

## True while a command is on its way.
var sending: bool = false

var _screen: GameScreen


func _init(screen: GameScreen) -> void:
	_screen = screen


## The banner, the status line and the header take height from the map first; once it has none left,
## the hold's panel has to give way too, which a size change of either of these says.
func on_layout_changed() -> void:
	if _screen._hold_desk.panel.visible:
		share_height()


## Opens the panel of the own town on `space`, closing the other lists, or closes an open one when
## the tap was elsewhere. The hold's panel is not a tap's to open or close.
func open_for(space: String, now_ms: int) -> void:
	var view := _screen._poller.view
	if view == null or view.own_town(space) == null:
		if _screen._town_panel.visible:
			_screen.close_tap_panel()
		return
	# Closes Seats, Fights, Supply, Build and the inbox first: they share this part of the screen.
	_screen._seats_button.button_pressed = false
	_screen._fights_button.button_pressed = false
	_screen._supply_button.button_pressed = false
	_screen._build_button.button_pressed = false
	_screen.set_inbox_collapsed(true)
	_screen._hold_desk.panel.close()
	_screen._town_panel.open(view, space)
	_screen._town_panel.set_busy(sending)
	_screen._town_panel.update_time(now_ms)
	_screen._show_panels()


## Sets how often a town's line asks the hold for its good.
func set_request(space: String, good: String, hours: int) -> void:
	var commands := _screen.service.towns
	await _run(commands.set_request.bind(_screen.entry.game_id, space, good, hours))


## Disables a town's line, or lets it work again.
func set_line_disabled(space: String, good: String, disabled: bool) -> void:
	var commands := _screen.service.towns
	await _run(commands.set_line_disabled.bind(_screen.entry.game_id, space, good, disabled))


## Splits the height between the map and what is below it. The inbox and the lists take a third,
## the hold's panel `RECRUIT_SHARE` of the screen, and a town's panel what it needs to show whole,
## leaving a strip of map. A tap on a damaged space also asks about its repair over the map, and one
## in a fight says what applies there: the map keeps those in reach and either panel scrolls. While
## the keyboard is open the hold's panel has only the lists' third, so the composer stays above it.
func share_height() -> void:
	var below := _screen._below
	var bar := _screen._order_bar
	var map_share := GameScreen.MAP_STRETCH
	var below_share := 1.0
	var height := _screen._map.size.y + below.size.y
	var hold_open := _screen._hold_desk.panel.visible
	var recruiting := hold_open and not _screen._keyboard_open
	# A scrollbar coming with a long queue would narrow the panel and rewrap what is over a button.
	_screen._lists_scroll.vertical_scroll_mode = (
		ScrollContainer.SCROLL_MODE_RESERVE if hold_open else ScrollContainer.SCROLL_MODE_AUTO
	)
	below.custom_minimum_size.y = _recruit_height() if recruiting else 0.0
	if hold_open:
		below.size_flags_vertical = (
			Control.SIZE_SHRINK_BEGIN if recruiting else Control.SIZE_EXPAND_FILL
		)
	var panel := _screen._town_panel
	var map_needed := GameScreen.TOWN_MAP_STRIP
	if panel.visible and height > GameScreen.TOWN_MAP_STRIP:
		map_needed = maxf(map_needed, _strips_height())
		var needed := panel.get_combined_minimum_size().y
		if bar.get_parent() == below and bar.visible:
			needed += bar.get_combined_minimum_size().y
		below_share = clampf(height - map_needed, TouchLayout.MIN_TOUCH_SIZE, needed)
		map_share = height - below_share
	_screen._map.size_flags_stretch_ratio = map_share
	below.size_flags_stretch_ratio = below_share


## How far down the map the open fight and repair strips reach; 0 with neither.
func _strips_height() -> float:
	var reach := 0.0
	for strip: Control in [_screen._fight_strip, _screen._repair_strip]:
		if strip.visible:
			reach = maxf(reach, strip.offset_top + strip.get_combined_minimum_size().y)
	return reach


## The hold's panel's height: `RECRUIT_SHARE` of the screen, less where the map would keep less than
## its strip, where an open strip would be cut off, or where the composer would leave the screen.
## The map's strip is measured without the banner and the status line, which come and go with the
## commands and so take the map's height before they move a Train button.
func _recruit_height() -> float:
	var others := 0.0
	var transient := 0.0
	for child: Control in _screen._map.get_parent().get_children():
		if child == _screen._map or child == _screen._below or not child.visible:
			continue
		var tall := child.get_combined_minimum_size().y
		others += tall
		if child == _screen._banner or child == _screen._status_label:
			transient += tall
	var screen_height := _screen.size.y
	var wanted := minf(
		screen_height * RECRUIT_SHARE,
		screen_height - (others - transient) - GameScreen.TOWN_MAP_STRIP,
	)
	wanted = minf(wanted, screen_height - others - _strips_height())
	return maxf(wanted, TouchLayout.MIN_TOUCH_SIZE)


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
