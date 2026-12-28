shader_type canvas_item;
render_mode unshaded;
// The map's ground in the pixel style (#391), one pixel of art to a pixel of the picture. Drawn
// twice by `MapGround`: first the terrain and roads, then, over the trees and hills, the hex edges
// and the fog (`over`). What is in each hex comes from `cells`, the colours from `GamePalette`.

uniform bool over = false;
// A texel per hex: red is the terrain (from 1; 0 is no hex) + 8 in the capital + 16 outside the
// vision; green has a bit for each side a road leads to, blue for each of those not in full
// condition, alpha for each into or out of a damaged space.
uniform sampler2D cells : filter_nearest, repeat_disable;
uniform ivec2 first_hex;
uniform ivec2 hex_count;
// The pixel of hex (0, 0)'s centre, and the way from a hex's centre to each neighbour's.
uniform vec2 origin;
uniform vec2 steps[6];
uniform vec4 ground[36];
uniform vec4 edge[6];
uniform vec4 edge_calm[6];
uniform vec4 edge_plain;
uniform vec4 edge_city;
uniform vec4 edge_road;
uniform vec4 sand;
uniform vec4 foam;
uniform vec4 cobble[5];
uniform vec4 dirt[4];
uniform vec4 bridge[3];
uniform vec4 scorched;
uniform vec4 fog;

varying vec2 pixel;

void vertex() {
	pixel = VERTEX;
}

float hash(ivec2 p, int seed) {
	uint n = uint(p.x) * 374761393u + uint(p.y) * 668265263u + uint(seed) * 1274126177u;
	n = (n ^ (n >> 13u)) * 1274126177u;
	return float((n ^ (n >> 16u)) & 0xffffu) / 65535.0;
}

float noise(vec2 p, int seed) {
	ivec2 i = ivec2(floor(p));
	vec2 f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	float top = mix(hash(i, seed), hash(i + ivec2(1, 0), seed), f.x);
	float low = mix(hash(i + ivec2(0, 1), seed), hash(i + ivec2(1, 1), seed), f.x);
	return mix(top, low, f.y);
}

vec2 jitter(vec2 p, float reach) {
	return p + (vec2(noise(p / 5.0, 1), noise(p / 5.0, 2)) - 0.5) * reach;
}

ivec2 hex_at(vec2 p) {
	vec2 a = (p - origin) / vec2(steps[4].x, abs(steps[0].y));
	vec3 cube = vec3(a.x - a.y / 2.0, 0.0, a.y);
	cube.y = -cube.x - cube.z;
	vec3 near = floor(cube + 0.5);
	vec3 off = abs(near - cube);
	if (off.x > off.y && off.x > off.z) {
		near.x = -near.y - near.z;
	} else if (off.y <= off.z) {
		near.z = -near.x - near.y;
	}
	return ivec2(int(near.x), int(near.z));
}

ivec4 cell(ivec2 hex) {
	ivec2 at = hex - first_hex;
	if (any(lessThan(at, ivec2(0))) || any(greaterThanEqual(at, hex_count))) {
		return ivec4(0);
	}
	return ivec4(texelFetch(cells, at, 0) * 255.0 + 0.5);
}

// The terrain a pixel shows, from 1, with 8 more in the capital: its hex's, or near an edge now and
// then the neighbour's, so that terrains run into each other. 0 off the map.
int kind_at(vec2 p) {
	int own = cell(hex_at(p)).r & 15;
	if (own == 0) {
		return 0;
	}
	int near = cell(hex_at(jitter(p, 11.0))).r & 15;
	return near == 0 ? own : near;
}

bool is_wet(int kind) {
	return (kind & 7) >= 5;
}

vec4 shade_of(int kind, int light) {
	return ground[(((kind & 7) - 1) * 2 + (kind >> 3)) * 3 + light];
}

// The distance to the nearest road, how far along it from the hex's centre, and its condition: 0
// in full condition, 1 not, 2 damaged.
vec3 road_at(vec2 p) {
	ivec2 hex = hex_at(p);
	ivec4 here = cell(hex);
	vec2 from = p - origin - vec2(float(hex.x) * steps[4].x + float(hex.y) * steps[5].x, float(hex.y) * steps[5].y);
	vec3 best = vec3(99.0, 0.0, 0.0);
	for (int side = 0; side < 6; side++) {
		if ((here.g >> side & 1) == 0) {
			continue;
		}
		vec2 way = steps[side] / 2.0;
		float along = clamp(dot(from, way) / dot(way, way), 0.0, 1.0);
		float far = distance(from, way * along);
		if (far < best.x) {
			float state = (here.a >> side & 1) == 1 ? 2.0 : float(here.b >> side & 1);
			best = vec3(far, along * length(way), state);
		}
	}
	return best;
}

vec3 road_near(vec2 p, int kind) {
	bool rough = (kind & 7) != 1;
	return road_at(jitter(p, rough ? 5.0 : 1.5));
}

bool is_paved(vec3 road, int kind) {
	return road.x < ((kind & 7) != 1 ? 3.6 : 4.2);
}

// Whether a road that is not in full condition has a gap here.
bool is_gap(vec3 road) {
	return road.z > 0.5 && mod(road.y + 1.0, 6.0) > 3.4;
}

vec4 road_color(vec2 p, vec3 road, int kind) {
	ivec2 i = ivec2(p);
	float grain = hash(i, 3);
	if (is_wet(kind)) {
		return road.x > 2.4 ? bridge[0] : (i.x + i.y) % 3 != 0 ? bridge[1] : bridge[2];
	}
	if ((kind & 7) != 1) {
		if (road.x > 2.7) {
			return mix(shade_of(kind, 0) * 0.9, dirt[3], 0.3);
		}
		return grain > 0.88 ? dirt[1] : grain < 0.1 ? dirt[2] : dirt[0];
	}
	int row = i.y / 3;
	int moved = i.x + (row % 2) * 2;
	float stone = hash(ivec2(moved / 4, row), 9);
	if (road.x > 3.2) {
		return cobble[0];
	}
	if (i.y % 3 == 0 || moved % 4 == 0) {
		return cobble[1];
	}
	return stone > 0.7 ? cobble[3] : stone < 0.3 ? cobble[4] : cobble[2];
}

vec4 ground_color(vec2 p, int kind) {
	bool wet = is_wet(kind);
	bool shore = false;
	for (int side = 0; side < 4; side++) {
		vec2 next = side == 0 ? vec2(1, 0) : side == 1 ? vec2(-1, 0) : side == 2 ? vec2(0, 1) : vec2(0, -1);
		int beside = kind_at(p + next);
		shore = shore || (beside != 0 && is_wet(beside) != wet);
	}
	if (shore) {
		return wet ? foam : sand;
	}
	if (wet) {
		// A river's glints run slantwise and close together, a lake's lie flat and far apart.
		bool river = (kind & 7) == 5;
		vec2 flow = river ? vec2((p.x + p.y) / 7.0, (p.y - p.x * 0.5) / 1.8) : vec2(p.x / 7.0, p.y / 1.6);
		return shade_of(kind, noise(flow, 6) > (river ? 0.7 : 0.8) ? 1 : 0);
	}
	float patch_light = noise(p / 3.0, 4);
	return shade_of(kind, patch_light > 0.68 ? 1 : patch_light < 0.3 ? 2 : 0);
}

vec4 terrain(vec2 p) {
	int kind = kind_at(p);
	if (kind == 0) {
		return vec4(0.0);
	}
	vec3 road = road_near(p, kind);
	if (!is_paved(road, kind)) {
		return ground_color(p, kind);
	}
	if (!is_gap(road)) {
		return road_color(p, road, kind);
	}
	bool burnt = road.z > 1.5 && hash(ivec2(p), 12) > 0.45;
	return burnt ? scorched : ground_color(p, kind);
}

bool other(vec2 p, ivec2 hex, vec2 by) {
	ivec2 next = hex_at(p + by);
	return next != hex && cell(next).r != 0;
}

vec4 put(vec4 under, vec4 top) {
	float alpha = top.a + under.a * (1.0 - top.a);
	if (alpha <= 0.0) {
		return vec4(0.0);
	}
	return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / alpha, alpha);
}

vec4 edges_and_fog(vec2 p) {
	ivec2 hex = hex_at(p);
	int here = cell(hex).r;
	if (here == 0) {
		return vec4(0.0);
	}
	int plain = (here & 7) - 1;
	vec4 color = vec4(0.0);
	int shown = kind_at(p);
	bool line = other(p, hex, vec2(1, 0)) || other(p, hex, vec2(0, 1));
	if (is_paved(road_near(p, shown), shown)) {
		color = line ? edge_road : color;
	} else if (line) {
		color = edge[plain].a > 0.0 ? put(vec4(edge_calm[plain].rgb, 0.6), edge[plain]) : (here & 8) != 0 ? edge_city : edge_plain;
	} else if (edge[plain].a > 0.0) {
		if (other(p, hex, vec2(-1, 0)) || other(p, hex, vec2(0, -1))) {
			color = vec4(edge_calm[plain].rgb, 0.5);
		} else if (other(p, hex, vec2(2, 0)) || other(p, hex, vec2(0, 2))
				|| other(p, hex, vec2(-2, 0)) || other(p, hex, vec2(0, -2))) {
			color = vec4(edge_calm[plain].rgb, 0.28);
		}
	}
	return here >= 16 ? put(color, fog) : color;
}

void fragment() {
	vec2 p = floor(pixel);
	COLOR = over ? edges_and_fog(p) : terrain(p);
}
