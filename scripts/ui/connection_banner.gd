class_name ConnectionBanner
extends PanelContainer
## A strip that says the server cannot be reached (#42). Screens feed it every request result:
## a connection failure (network, timeout or a 5xx, the kinds `ApiResult.is_retryable` names)
## shows it; any success hides it again. Other failures (bad JSON, 4xx, 401) leave it alone, since
## they are not network loss and the screen reports them itself. The banner never retries; the
## screen keeps asking and the next success clears it, so the player never has to restart.

const PREFIX := "No connection"
const SUFFIX := "Retrying automatically..."

var _label: Label


func _init() -> void:
	visible = false
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.55, 0.12, 0.1)
	style.set_content_margin_all(8)
	add_theme_stylebox_override("panel", style)
	_label = Label.new()
	_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_label.add_theme_color_override("font_color", Color.WHITE)
	add_child(_label)


## True when `result` means the server could not be reached or could not answer.
static func is_connection_failure(result: ApiResult) -> bool:
	return not result.ok and result.is_retryable()


## Shows or hides the banner for one request result. Returns true when the result was a connection
## failure (and so is now shown by the banner).
func observe(result: ApiResult) -> bool:
	if result.ok:
		visible = false
		return false
	if not is_connection_failure(result):
		return false
	_label.text = "%s: %s %s" % [PREFIX, result.error_message, SUFFIX]
	visible = true
	return true


## A request got through: hide the banner.
func recovered() -> void:
	visible = false


func text() -> String:
	return _label.text
