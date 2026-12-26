class_name TouchLayout
extends RefCounted
## Phone layout helpers (#59). On a phone one UI unit is one Android dp (1/160 inch): `main.gd`
## sets the window's content scale size to the window size divided by `dpi / 160`. PC windows keep
## the project stretch settings. Each frame on a phone `main.gd` also insets the screens away from
## the camera cutout and system bars (the display safe area) and the on-screen keyboard. The screens
## make every button and text box at least `MIN_TOUCH_SIZE` units in both directions.

## Android's recommended minimum touch target, in dp.
const MIN_TOUCH_SIZE := 48.0
## The dpi at which one dp is one pixel (Android's baseline density).
const BASE_DPI := 160.0

## Returns the height the display server reports; tests replace it, as a PC has no keyboard.
static var read_reported_keyboard_px: Callable = _reported_keyboard_px
## One for the whole app: `main.gd` and `game_screen.gd` must believe the same height.
static var _keyboard := KeyboardHeight.new(_read_keyboard_px, _focus_owner)


## True on a phone (any mobile export); the phone-only scaling and insets apply only then.
static func is_phone() -> bool:
	return OS.has_feature("mobile")


## The on-screen keyboard's height in screen pixels, 0 while it is closed. Only a phone has one;
## elsewhere the display server is not asked, as it reports an error without keyboard support.
## Not the reported height as it is: see `KeyboardHeight`.
static func keyboard_height() -> int:
	return _keyboard.current()


## Ends text editing and stops believing the reported height; `main.gd` calls it on app pause.
static func forget_keyboard() -> void:
	_keyboard.forget()


static func _read_keyboard_px() -> int:
	return read_reported_keyboard_px.call()


static func _reported_keyboard_px() -> int:
	return DisplayServer.virtual_keyboard_get_height() if is_phone() else 0


static func _focus_owner() -> Control:
	return (Engine.get_main_loop() as SceneTree).root.gui_get_focus_owner()


## Physical pixels per UI unit for a screen of `dpi`. Never below 1, so a low or unknown dpi keeps
## pixels as they are.
static func density(dpi: int) -> float:
	if dpi <= 0:
		return 1.0
	return maxf(1.0, dpi / BASE_DPI)


## The content scale size (in UI units, dp) for a window of `window_px` pixels at `dpi`.
static func phone_content_size(window_px: Vector2i, dpi: int) -> Vector2i:
	var factor := density(dpi)
	return Vector2i(roundi(window_px.x / factor), roundi(window_px.y / factor))


## Sets the window's content scale so one UI unit is one dp. Called on a phone only.
static func fit_phone_window(window: Window) -> void:
	window.content_scale_size = phone_content_size(window.size, DisplayServer.screen_get_dpi())


## The space to keep clear on each side, in UI units, as (left, top, right, bottom): the part of the
## window outside the display safe area (camera cutout, system bars), and at the bottom at least the
## on-screen keyboard height. `window_rect`, `safe_area` and `keyboard_px` are in screen pixels;
## `ui_size` is the viewport size in UI units. An empty safe area means "unknown" and is ignored.
static func insets(
		window_rect: Rect2i,
		safe_area: Rect2i,
		keyboard_px: int,
		ui_size: Vector2,
) -> Vector4:
	if window_rect.size.y <= 0:
		return Vector4.ZERO
	var left := 0
	var top := 0
	var right := 0
	var bottom := 0
	if safe_area.has_area():
		left = maxi(0, safe_area.position.x - window_rect.position.x)
		top = maxi(0, safe_area.position.y - window_rect.position.y)
		right = maxi(0, window_rect.end.x - safe_area.end.x)
		bottom = maxi(0, window_rect.end.y - safe_area.end.y)
	bottom = maxi(bottom, keyboard_px)
	var units_per_px := ui_size.y / window_rect.size.y
	return Vector4(left, top, right, bottom) * units_per_px


## Applies `insets` (from `insets()`) to a full-rect control, shrinking it away from each edge.
static func apply_insets(control: Control, clear: Vector4) -> void:
	control.offset_left = clear.x
	control.offset_top = clear.y
	control.offset_right = -clear.z
	control.offset_bottom = -clear.w


## Gives `control` at least the minimum touch size in both directions and returns it.
static func touch_sized(control: Control) -> Control:
	control.custom_minimum_size = Vector2(
		maxf(control.custom_minimum_size.x, MIN_TOUCH_SIZE),
		maxf(control.custom_minimum_size.y, MIN_TOUCH_SIZE),
	)
	return control


## Makes each item of a dropdown's list at least the minimum touch size tall, by raising the
## popup's vertical separation (an item is one line of text plus the separation).
static func touch_sized_popup(popup: PopupMenu) -> void:
	var font := popup.get_theme_font("font")
	var text_height := font.get_height(popup.get_theme_font_size("font_size"))
	var needed := ceili(MIN_TOUCH_SIZE - text_height)
	var separation := maxi(popup.get_theme_constant("v_separation"), needed)
	popup.add_theme_constant_override("v_separation", separation)


## Puts a full-rect `screen` just below a top `strip` (the debug server check), so the strip covers
## nothing on it.
static func below_strip(screen: Control, strip: Control) -> void:
	screen.offset_top = strip.size.y
