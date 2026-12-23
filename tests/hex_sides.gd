class_name HexSides
extends RefCounted
## Which hexes are neighbours, worked out apart from the client's code so that tests can check it.


## Whether two hexes share a side (each hex has up to six such neighbours).
static func share(a: Vector2i, b: Vector2i) -> bool:
	var d := a - b
	return maxi(maxi(absi(d.x), absi(d.y)), absi(d.x + d.y)) == 1
