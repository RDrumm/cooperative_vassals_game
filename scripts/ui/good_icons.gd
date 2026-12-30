class_name GoodIcons
extends RefCounted
## The pictures of the goods (#504), drawn for this game as rows of characters, one character a
## "pixel": there is no art file. `.` is see-through, the other characters name colours in
## `GamePalette.ICON_COLOURS`. A raw good and what it is refined into share no shape, so they are
## told apart without colour.

## Pixels of the picture to one character of its rows.
const SCALE := 2
## The side of a picture, in characters.
const SIDE := 12
## Also drawn: the mark of a refining line at work.
const WORKING := "working"
const PICTURES: Dictionary[String, Array] = {
	"grain": [
		"............",
		".....y......",
		"....yYy.y...",
		".y..yYy.Yy..",
		".Yy.yYy.Yy..",
		".yY..y..yY..",
		"..yY.g.Yy...",
		"...y.g.y....",
		"....ggg.....",
		".....g......",
		".....g......",
		"............",
	],
	"fish": [
		"............",
		"............",
		"....kkkk....",
		"k..kbbbbk...",
		"kkkbbbbibk..",
		"kbbbbbbbbbk.",
		"kbbwwwwwwbk.",
		"kkkwwwwwwk..",
		"k..kwwwwk...",
		"....kkkk....",
		"............",
		"............",
	],
	"logs": [
		"............",
		"............",
		"...kkkk.....",
		"..kttttk....",
		"..kttott....",
		"..kkkkkkkk..",
		".kttttkttttk",
		".ktootkttoot",
		".kttttkttttk",
		"..kkkk..kkkk",
		"............",
		"............",
	],
	"stone": [
		"............",
		"............",
		"....kkk.....",
		"...kssSk....",
		"..ksssSSk...",
		"..kssSSSkk..",
		".kkkkSSkssk.",
		"kssSkkkssSSk",
		"ksSSSkksSSSk",
		"kkkkkkkkkkkk",
		"............",
		"............",
	],
	"ore": [
		"............",
		"............",
		"....kkkk....",
		"..kkddddk...",
		".kdddodddk..",
		".kdoodddddk.",
		"kddddddoodk.",
		"kddddddodddk",
		"kdddooddddk.",
		".kkkkkkkkk..",
		"............",
		"............",
	],
	"gold": [
		"............",
		"....kkkk....",
		"..kkyyyykk..",
		"..kyYYYYyk..",
		".kyYyyyyYyk.",
		".kyYyYYyYyk.",
		".kyYyYYyYyk.",
		".kyYyyyyYyk.",
		"..kyYYYYyk..",
		"..kkyyyykk..",
		"....kkkk....",
		"............",
	],
	"food": [
		"............",
		"............",
		"....kkkk....",
		"..kkTTTTkk..",
		".kTToTToTTk.",
		"kTToTToTToTk",
		"kTTTTTTTTTTk",
		"kttttttttttk",
		"ktttttttttTk",
		".kkkkkkkkkk.",
		"............",
		"............",
	],
	"wood": [
		"............",
		"........kkk.",
		"......kkoook",
		"....kkooookk",
		"..kkooookktk",
		"kkooookkttk.",
		"koookkttkk..",
		"kkkttttk....",
		"kttttkk.....",
		"kttkk.......",
		"kkk.........",
		"............",
	],
	"cut_stone": [
		"............",
		"............",
		"...kkkkkkkk.",
		"..kwwwwwwkk.",
		".kwwwwwwksk.",
		"kkkkkkkkssk.",
		"kssssssksSk.",
		"kssssssksSk.",
		"kssssssksk..",
		"kSSSSSSkk...",
		"kkkkkkkk....",
		"............",
	],
	"metal": [
		"............",
		"............",
		"............",
		"....kkkkkk..",
		"...kwwwwwwk.",
		"..kwwwwwwkk.",
		".kkkkkkkkdk.",
		".kmmmmmmkdk.",
		"kmmmmmmmmkk.",
		"kmmmmmmmmk..",
		"kkkkkkkkkk..",
		"............",
	],
	"working": [
		"............",
		".....kk.....",
		"..kk.yy.kk..",
		"..kyyyyyyk..",
		"...yy..yy...",
		".kyy....yyk.",
		".kyy....yyk.",
		"...yy..yy...",
		"..kyyyyyyk..",
		"..kk.yy.kk..",
		".....kk.....",
		"............",
	],
}

static var _textures: Dictionary[String, Texture2D] = { }


## The picture of `good` (or of `WORKING`), `SIDE * SCALE` pixels a side; null without one.
static func texture(good: String) -> Texture2D:
	if not PICTURES.has(good):
		return null
	if not _textures.has(good):
		var image := Image.create_empty(SIDE, SIDE, false, Image.FORMAT_RGBA8)
		var rows: Array = PICTURES[good]
		for y in SIDE:
			var row: String = rows[y]
			for x in SIDE:
				if row[x] != ".":
					image.set_pixel(x, y, GamePalette.ICON_COLOURS[row[x]])
		image.resize(SIDE * SCALE, SIDE * SCALE, Image.INTERPOLATE_NEAREST)
		_textures[good] = ImageTexture.create_from_image(image)
	return _textures[good]


## A control showing the picture of `good`, named for the player who rests on it.
static func picture(good: String) -> TextureRect:
	var rect := TextureRect.new()
	rect.texture = texture(good)
	rect.stretch_mode = TextureRect.STRETCH_KEEP_CENTERED
	rect.tooltip_text = "Working" if good == WORKING else SupplyPanel.good_name(good)
	return rect


## A good's picture with `amount` after it, as one piece that can wrap with others.
static func amount_of(good: String, amount: int) -> HBoxContainer:
	var box := HBoxContainer.new()
	box.add_child(picture(good))
	var label := Label.new()
	label.text = str(amount)
	box.add_child(label)
	return box
