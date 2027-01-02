/** The ruleset: tunable numbers, resolved once and stored on the game at creation (architecture A4). */

/** The game sizes there are (designer, 2026-12-18), smallest first. Each has its own map settings (`MAP_LAYOUTS`). */
export const PLAYER_COUNTS = [4, 8] as const;
export type PlayerCount = (typeof PLAYER_COUNTS)[number];
/** The size of a game when none is asked for. */
export const DEFAULT_PLAYER_COUNT: PlayerCount = 4;
/** For messages: "4 or 8". */
export const PLAYER_COUNTS_TEXT = PLAYER_COUNTS.join(" or ");

export function isPlayerCount(value: unknown): value is PlayerCount {
  return (PLAYER_COUNTS as readonly unknown[]).includes(value);
}

export interface Ruleset {
  /**
   * Bumped whenever the default numbers or the settings change. A game keeps the values it was created with, and one
   * of another version cannot be loaded (designer, 2026-11-29 and 2026-12-18; `parseStoredRuleset`).
   */
  version: number;
  /** Game seconds a bearer needs to hop into an open space without a road; terrain and roads then scale it. */
  bearer_seconds_per_hop: number;
  bearers_per_seat: number;
  /** As `bearer_seconds_per_hop`, for a Builder (#530). */
  builder_seconds_per_hop: number;
  /** As `bearer_seconds_per_hop`, for a Wagon (MH-22). */
  wagon_seconds_per_hop: number;
  /** The wood each resource building costs (#506). */
  build_cost_farm_wood: number;
  build_cost_fishery_wood: number;
  build_cost_lumber_camp_wood: number;
  build_cost_quarry_wood: number;
  build_cost_mine_wood: number;
  build_cost_gold_mine_wood: number;
  /** What claiming an outer town takes from the supply (#505). */
  claim_cost_wood: number;
  claim_cost_food: number;
  /** Game hours a Builder needs to build a resource building with all its materials there. */
  building_build_hours: number;
  /** How much of its raw good a finished resource building sends to a town each time. */
  building_output_amount: number;
  /** Game hours from a building being finished to its first Wagon, and from each Wagon to the next (#587). */
  building_output_interval_hours: number;
  /** Game hours between two checks of what a build site misses, counted from when its Builder set off. */
  site_wagon_interval_hours: number;
  message_max_length: number;
  /** The most orders and messages of one seat that wait for a free bearer (#496). */
  send_queue_limit: number;
  /** How far from its seat's hold a space is in vision. */
  vision_radius_hops: number;
  /** How far from one of its seat's units a space is in vision. */
  unit_vision_radius_hops: number;
  /** Game seconds a scouting Scout needs to raise an open space's intel from empty to full. */
  intel_rise_seconds: number;
  /** Rise time of a rough space, as a percentage of an open one's (100 or more). */
  rough_intel_time_percent: number;
  /** Game seconds a full intel level takes to drain to empty once no Scout is scouting the space. */
  intel_drain_seconds: number;
  /** Game seconds a unit of any kind needs to hop into an open space without a road. */
  unit_seconds_per_hop: number;
  /** Hop time into a rough space, as a percentage of the time into an open one (100 or more). */
  rough_terrain_time_percent: number;
  /** Hop time along an undamaged road, as a percentage of the time without a road (1 to 100). */
  road_time_percent: number;
  /**
   * The condition a damaged road acts as, 1 to 50 (MH-15, #442): a little speed-up, so travellers keep to it where the
   * ways are otherwise equal. 10 with a `road_time_percent` of 50 makes a hop take 95% of the time without a road.
   */
  damaged_road_condition: number;
  /** Game days a seat's account may go without opening the game before it is kicked (MH-13; 3 by default). */
  inactivity_kick_days: number;
  /** Game hours a kick vote stays open before it expires (MH-13). */
  kick_vote_hours: number;
  /** Game hours between raider batches, the first one that long after the start (MH-06). */
  raider_batch_hours: number;
  /** Raiders each seat of the game adds to every batch, empty and frozen seats included (MH-06). */
  raiders_per_player_per_batch: number;
  /**
   * One camp forms every `camp_interval_hours` for every `camp_interval_players` seats, spread evenly over the raider
   * batches (MH-06, #573).
   */
  camp_interval_hours: number;
  camp_interval_players: number;
  /** No raider appears this near a camp (in a straight line), and no camp forms this near a hold, owned town or camp. */
  camp_range_hexes: number;
  /** As `camp_range_hexes`, around ruins: no raider appears and no camp forms. */
  ruin_range_hexes: number;
  /** The most units in a camp. */
  camp_max_units: number;
  /** A camp's new units are trolls until it has this many; the others are warriors. */
  camp_trolls: number;
  /** How many times likelier a raider on rough ground is to become a camp than one on open ground. */
  camp_rough_weight: number;
  /** Game hours a raider stays; a whole number of batch intervals (MH-06). */
  raider_stay_hours: number;
  /**
   * Game hours between a raider's raids, the first one that long after it appears (MH-06). A whole number of batch
   * intervals.
   */
  raid_interval_hours: number;
  /** Game hours one Builder needs to repair a damaged space; more on the same space divide it (#420). */
  repair_hours: number;
  /** The raids that leave a town or a building fully damaged, so that it stops (#507). */
  raid_damage_steps: number;
  /** The share of each good a town or build site stores that a raid takes, in percent, rounded up (#507). */
  raid_take_percent: number;
  /** How long after it is destroyed a bearer or Builder is back at its hold (#419). */
  respawn_hours: number;
  /** Health of an unwounded Soldier and of a raider (MH-16). */
  soldier_health: number;
  raider_health: number;
  /** The chance each round that a Soldier or a raider hits, in percent, in steps of 10: the dice have ten sides. */
  soldier_hit_percent: number;
  raider_hit_percent: number;
  /** What the attacker loses from its hit chance in rough terrain, in a town and in a hold; they add up (MH-16). */
  attack_rough_penalty_percent: number;
  attack_town_penalty_percent: number;
  attack_hold_penalty_percent: number;
  /** What every Soldier gains while Soldiers of two or more players take part in the fight. */
  shared_fight_bonus_percent: number;
  /** Game hours a round takes, the first one too. */
  fight_round_hours: number;
  /** Game hours a past fight stays in a seat's combat log (#417). */
  fight_log_hours: number;
  /** Game hours between the moments that a hold's population makes gold, the first one that long after the start. */
  hold_gold_interval_hours: number;
  /** The gold each hold's population makes at each of those moments (MH-12, #502). */
  hold_gold_per_step: number;
  /** The most a supply holds of each good; what comes over it is lost (MH-12). */
  supply_cap_grain: number;
  supply_cap_fish: number;
  supply_cap_logs: number;
  supply_cap_stone: number;
  supply_cap_ore: number;
  supply_cap_gold: number;
  supply_cap_food: number;
  supply_cap_wood: number;
  supply_cap_cut_stone: number;
  supply_cap_metal: number;
  /** What every seat's supply holds of each good when the game starts; at most the cap. */
  supply_start_grain: number;
  supply_start_fish: number;
  supply_start_logs: number;
  supply_start_stone: number;
  supply_start_ore: number;
  supply_start_gold: number;
  supply_start_food: number;
  supply_start_wood: number;
  supply_start_cut_stone: number;
  supply_start_metal: number;
  /** What each refining line of a town stores of its raw good (MH-25, #504). */
  town_line_storage: number;
  /** Game hours a line takes to refine one piece. */
  town_refine_hours: number;
  /** The gold each town's population makes every `town_gold_interval_hours`. */
  town_gold_per_step: number;
  town_gold_interval_hours: number;
  /**
   * Game hours between the moments, the same for every town, at which towns send Wagons to the hold and requested goods
   * leave it. It divides every request setting, so it is 1 or 3.
   */
  town_wagon_interval_hours: number;
  /** How many pieces one delivery of a line's request brings at most. */
  town_request_amount: number;
  /** The request setting a new town's lines start with: game hours between deliveries, 0 for never. */
  town_request_start_hours: number;
  /** The most units a seat's training queue holds, the one in training included (MH-21). */
  training_queue_limit: number;
  /** What training one unit takes from the supply when it is queued, and the game hours it then takes. */
  training_soldier_food: number;
  training_soldier_wood: number;
  training_soldier_gold: number;
  training_soldier_hours: number;
  training_scout_food: number;
  training_scout_wood: number;
  training_scout_gold: number;
  training_scout_hours: number;
  /** Game hours between upkeeps, the same moment for every seat, the first one that long after the start (MH-17). */
  upkeep_interval_hours: number;
  /** What one unit takes from the supply at each upkeep. */
  upkeep_soldier_food: number;
  upkeep_soldier_gold: number;
  upkeep_scout_food: number;
  upkeep_scout_gold: number;
  /** The map (`mapgen.ts`): hex steps wanted between neighbouring holds. */
  map_hold_spacing_hexes: number;
  /** Hex steps from the market to the rim of the capital. */
  map_capital_radius_hexes: number;
  /** Hex steps from the holds to the map edge. */
  map_outer_width_hexes: number;
  /** Towns in each seat's domain. */
  map_towns_per_domain: number;
  /** Hex steps from a hold to each of its towns. */
  map_town_distance_hexes: number;
  /** Unclaimed towns in each seat's stretch of the outer ring. */
  map_outer_towns_per_domain: number;
  /**
   * The shortest and longest trip from a hold to each of its outer towns on the new map, in steps along a road over open
   * ground. Steps, not minutes, so that a change of travel speed leaves the maps alone (designer, 2026-12-28).
   */
  map_outer_town_min_steps: number;
  map_outer_town_max_steps: number;
  /**
   * Fairness between players (#394): how much longer, in percent, the slowest seat's trip may be than the fastest's,
   * from its hold to the market, to its starting towns and its outer towns (each the average of its towns), and from the
   * map edge along its main road to its hold. The market one is no limit since 2026-12-28: it only says how much uneven
   * trips there count when the best map is picked.
   */
  map_fair_market_percent: number;
  map_fair_town_percent: number;
  map_fair_outer_percent: number;
  map_fair_edge_percent: number;
  /**
   * How far from their hold or an owned town a player may build, in spaces in a straight line. The map also needs each
   * marked space to be within as many steps of travel of the player it is for (#395).
   */
  build_range_hexes: number;
  /**
   * How many deposits of each kind a map aims for, all near outer towns, and the least share of them, in percent, that a
   * map must have. Stone takes the place of ore that has none.
   */
  map_stone_deposits: number;
  map_ore_deposits: number;
  map_gold_deposits: number;
  map_deposit_min_percent: number;
  /**
   * Timber and fish spots for each seat, where the ground allows, and how many of them in reach of its hold and starting
   * towns. Every seat is promised the timber at the start; the rest it may lack.
   */
  map_timber_spots: number;
  map_start_timber_spots: number;
  map_fish_spots: number;
  map_start_fish_spots: number;
  /** Room for this many farms is needed next to each seat's starting towns. */
  map_farm_room: number;
  /**
   * What each marked space, and each open space next to a town, counts for in a seat's worth, and how much more, in
   * percent, the richest seat may be worth than the poorest. They only balance the map.
   */
  map_worth_deposit: number;
  map_worth_timber: number;
  map_worth_fish: number;
  map_worth_farm: number;
  map_fair_worth_percent: number;
  /** How many maps are made for a game; the most even one that meets every rule is kept. */
  map_candidates: number;
  /** When none of those meets every rule, more are made until one does, up to this many in all. */
  map_candidates_max: number;
  /**
   * How strongly terrain is pulled towards the map edge: the odds that a feature starts on a hex rise with its distance
   * beyond the capital to this power. 0 spreads features evenly.
   */
  map_outward_pull: number;
  /**
   * The land each kind of feature covers, in percent of the hexes outside the capital and before features overlap, and
   * the smallest and largest size of one, every size in between being as likely. The number of features follows.
   */
  map_forest_percent: number;
  map_forest_min_hexes: number;
  map_forest_max_hexes: number;
  map_mountain_percent: number;
  map_range_min_length: number;
  map_range_max_length: number;
  /** The chance of hills on each hex beside a mountain. They come on top of `map_hill_group_percent`. */
  map_range_hill_percent: number;
  /** Groups of hills away from the ranges. */
  map_hill_group_percent: number;
  map_hill_group_min_hexes: number;
  map_hill_group_max_hexes: number;
  map_lake_percent: number;
  map_lake_min_hexes: number;
  map_lake_max_hexes: number;
  /** Rivers for every 1000 hexes of map edge, the shortest and longest in percent of the map's width, and the widest. */
  map_rivers_per_1000_edge_hexes: number;
  map_river_min_length_percent: number;
  map_river_max_length_percent: number;
  map_river_width: number;
  /** The longest bridge, in hexes of river or lake that a road crosses in a row. */
  map_bridge_max_hexes: number;
  /** How many hexes a road goes out of its way to make a bridge one hex shorter. */
  map_bridge_detour_hexes: number;
  /** Units each seat starts with, next to its hold. */
  map_starting_scouts: number;
  map_starting_soldiers: number;
}

/** The map settings that differ between the game sizes, tuned by the designer (2026-12-18 to 2027-01-01, `docs/map-tuning.md`). */
const MAP_LAYOUTS = {
  4: { map_hold_spacing_hexes: 9, map_capital_radius_hexes: 2, map_outer_width_hexes: 11, map_river_width: 2 },
  8: {
    map_hold_spacing_hexes: 6,
    map_capital_radius_hexes: 3,
    map_outer_width_hexes: 16,
    map_river_width: 3,
    map_stone_deposits: 18,
    map_ore_deposits: 14,
    map_gold_deposits: 5,
  },
} as const satisfies Record<PlayerCount, Partial<Ruleset>>;

/**
 * The defaults of a game of `DEFAULT_PLAYER_COUNT` players; `defaultRuleset` gives those of any size.
 * Placeholder numbers until the designer tunes them.
 * Remove when: set at playtest (OQ-12, OQ-19; vision ranges and intel rates, MH-03 and OQ-06; unit and bearer
 * speed, rough-terrain and road numbers; the terrain features and town distance of the map).
 */
export const DEFAULT_RULESET: Readonly<Ruleset> = {
  version: 38,
  bearer_seconds_per_hop: 600,
  bearers_per_seat: 2,
  // The speed of a Wagon, as a Builder travels beside one (designer, 2026-12-31). Remove when: the designer sets the
  // Builders' speed at playtest.
  builder_seconds_per_hop: 900,
  // Placeholder (#503). Remove when: the designer sets the Wagons' speed at playtest.
  wagon_seconds_per_hop: 900,
  // Placeholders (#506). Remove when: the designer sets the buildings' numbers at playtest.
  build_cost_farm_wood: 10,
  build_cost_fishery_wood: 10,
  build_cost_lumber_camp_wood: 10,
  build_cost_quarry_wood: 15,
  build_cost_mine_wood: 15,
  build_cost_gold_mine_wood: 20,
  // Placeholders (#505: wood and food, designer). Remove when: the designer sets a claim's cost at playtest.
  claim_cost_wood: 30,
  claim_cost_food: 10,
  building_build_hours: 6,
  building_output_amount: 2,
  building_output_interval_hours: 3,
  // Not a placeholder: every 3 hours (designer, 2026-12-30).
  site_wagon_interval_hours: 3,
  message_max_length: 280,
  // Remove when: the designer sets it (#496).
  send_queue_limit: 10,
  vision_radius_hops: 2,
  unit_seconds_per_hop: 600,
  rough_terrain_time_percent: 200,
  road_time_percent: 50,
  // Remove when: the designer sets the speed of a damaged road at playtest (MH-15).
  damaged_road_condition: 10,
  unit_vision_radius_hops: 1,
  intel_rise_seconds: 3600,
  rough_intel_time_percent: 200,
  intel_drain_seconds: 7200,
  // Not a placeholder: the designer chose 3 (2026-12-11).
  inactivity_kick_days: 3,
  // Remove when: the designer sets the time a kick vote stays open (MH-13).
  kick_vote_hours: 48,
  // Not placeholders: every 6 hours, 1 per player, 3 days (designer, 2026-12-25).
  raider_batch_hours: 6,
  raiders_per_player_per_batch: 1,
  raider_stay_hours: 72,
  // Not a placeholder: once a day (designer, 2026-12-24).
  raid_interval_hours: 24,
  // Placeholders (#573). Remove when: the designer sets the camp numbers at playtest.
  camp_interval_hours: 48,
  camp_interval_players: 4,
  camp_range_hexes: 3,
  ruin_range_hexes: 3,
  camp_max_units: 10,
  camp_trolls: 2,
  camp_rough_weight: 3,
  // Not a placeholder: 4 hours (designer, 2026-12-24).
  repair_hours: 4,
  // Not a placeholder: 2 raids (designer, 2026-12-27).
  raid_damage_steps: 2,
  // Placeholder (#507). Remove when: the designer sets the portion a raid takes at playtest.
  raid_take_percent: 25,
  // Not a placeholder: 1 day (designer, 2026-12-24).
  respawn_hours: 24,
  // Not placeholders: health, dice and round length are the designer's (2026-12-24).
  soldier_health: 2,
  raider_health: 1,
  soldier_hit_percent: 40,
  raider_hit_percent: 20,
  // The attacker's penalties and the bonus of fighting together (designer, 2026-12-31), taken from or added to the hit
  // chances above.
  attack_rough_penalty_percent: 10,
  attack_town_penalty_percent: 10,
  attack_hold_penalty_percent: 20,
  shared_fight_bonus_percent: 20,
  fight_round_hours: 1,
  // The designer's (2026-12-26): a past fight stays in the list for 7 days.
  fight_log_hours: 168,
  // Placeholders (#502). Remove when: the designer sets the goods numbers at playtest (OQ-07).
  hold_gold_interval_hours: 6,
  hold_gold_per_step: 5,
  supply_cap_grain: 100,
  supply_cap_fish: 100,
  supply_cap_logs: 100,
  supply_cap_stone: 100,
  supply_cap_ore: 100,
  supply_cap_gold: 200,
  supply_cap_food: 100,
  supply_cap_wood: 100,
  supply_cap_cut_stone: 100,
  supply_cap_metal: 100,
  supply_start_grain: 0,
  supply_start_fish: 0,
  supply_start_logs: 0,
  supply_start_stone: 0,
  supply_start_ore: 0,
  supply_start_gold: 20,
  supply_start_food: 20,
  supply_start_wood: 20,
  supply_start_cut_stone: 0,
  supply_start_metal: 0,
  // Placeholders (#504). Remove when: the designer sets the town numbers at playtest (OQ-07).
  town_line_storage: 10,
  town_refine_hours: 1,
  town_gold_per_step: 2,
  town_gold_interval_hours: 6,
  // Not a placeholder: every 3 hours (designer, 2026-12-30).
  town_wagon_interval_hours: 3,
  // Placeholder (#504). Remove when: the designer sets the delivery size at playtest (OQ-07).
  town_request_amount: 3,
  // Not a placeholder: 12 a day, which is 3 pieces every 6 hours (designer, 2026-12-30).
  town_request_start_hours: 6,
  // Not a placeholder: a queue of at most 10, the unit in training included (designer, 2026-12-30, #508).
  training_queue_limit: 10,
  // Placeholders (#508). Remove when: the designer sets the training costs and times at playtest (OQ-21). The goods a
  // unit costs are the designer's: food, wood and gold for a Soldier (2026-12-23), food and gold for a Scout (2026-12-30).
  training_soldier_food: 10,
  training_soldier_wood: 5,
  training_soldier_gold: 10,
  training_soldier_hours: 4,
  training_scout_food: 5,
  training_scout_wood: 0,
  training_scout_gold: 5,
  training_scout_hours: 2,
  // Placeholders (#509). Remove when: the designer sets the upkeep interval and amounts at playtest (OQ-17).
  upkeep_interval_hours: 24,
  upkeep_soldier_food: 2,
  upkeep_soldier_gold: 1,
  upkeep_scout_food: 1,
  upkeep_scout_gold: 1,
  ...MAP_LAYOUTS[DEFAULT_PLAYER_COUNT],
  // Not placeholders: 2 towns and one unit of each kind are the designer's (2026-12-14).
  map_towns_per_domain: 2,
  // Not a placeholder: 2 more towns per player are the designer's (2026-12-18).
  map_outer_towns_per_domain: 2,
  // The designer chose to have the two limits (2026-12-20). The shortest is a placeholder proposed from measured maps.
  // Remove when: the designer sets the shortest outer town travel time in a tuning round.
  map_outer_town_min_steps: 6,
  // Not a placeholder: the designer chose 60 minutes, 12 steps at today's speed, down from 90 (2026-12-27, #474).
  map_outer_town_max_steps: 12,
  // Not placeholders: the four limits are the designer's (2026-12-23), as are the least 1 farm, the 25% and the 2 timber
  // spots at the start below (2026-12-28).
  map_fair_market_percent: 35,
  map_fair_town_percent: 35,
  map_fair_outer_percent: 50,
  map_fair_edge_percent: 80,
  map_farm_room: 1,
  map_fair_worth_percent: 25,
  map_start_timber_spots: 2,
  // Placeholders. Remove when: the designer sets them in a tuning round.
  build_range_hexes: 3,
  map_stone_deposits: 10,
  map_ore_deposits: 8,
  map_gold_deposits: 3,
  map_deposit_min_percent: 85,
  map_timber_spots: 4,
  map_fish_spots: 4,
  map_start_fish_spots: 2,
  map_worth_deposit: 100,
  map_worth_timber: 25,
  map_worth_fish: 25,
  map_worth_farm: 5,
  map_candidates: 30,
  // Not a placeholder: the designer chose 300 (2026-12-23).
  map_candidates_max: 300,
  map_starting_scouts: 1,
  map_starting_soldiers: 1,
  map_town_distance_hexes: 3,
  map_outward_pull: 3,
  map_forest_percent: 35,
  map_forest_min_hexes: 15,
  map_forest_max_hexes: 25,
  map_mountain_percent: 7,
  map_range_min_length: 6,
  map_range_max_length: 8,
  map_range_hill_percent: 55,
  map_hill_group_percent: 12,
  map_hill_group_min_hexes: 6,
  map_hill_group_max_hexes: 10,
  map_lake_percent: 5,
  map_lake_min_hexes: 6,
  map_lake_max_hexes: 10,
  map_rivers_per_1000_edge_hexes: 26,
  map_river_min_length_percent: 56,
  map_river_max_length_percent: 94,
  map_bridge_max_hexes: 3,
  map_bridge_detour_hexes: 2,
};

/** The defaults of a game of `players` players. */
export function defaultRuleset(players: PlayerCount): Ruleset {
  return { ...DEFAULT_RULESET, ...MAP_LAYOUTS[players] };
}

const KEYS = Object.keys(DEFAULT_RULESET) as (keyof Ruleset)[];

/** Settings whose whole-number range is not the usual 1 to 1000000. The map ones also bound how big a map can get. */
const RANGES: Partial<Record<keyof Ruleset, readonly [number, number]>> = {
  damaged_road_condition: [1, 50],
  raid_damage_steps: [1, 10],
  raid_take_percent: [0, 100],
  camp_range_hexes: [1, 10],
  ruin_range_hexes: [1, 10],
  camp_max_units: [1, 1000],
  camp_trolls: [0, 1000],
  camp_rough_weight: [1, 100],
  soldier_health: [1, 100],
  raider_health: [1, 100],
  soldier_hit_percent: [0, 100],
  hold_gold_per_step: [0, 1_000_000],
  town_gold_per_step: [0, 1_000_000],
  town_request_start_hours: [0, 24],
  training_soldier_food: [0, 1_000_000],
  training_soldier_wood: [0, 1_000_000],
  training_soldier_gold: [0, 1_000_000],
  training_scout_food: [0, 1_000_000],
  training_scout_wood: [0, 1_000_000],
  training_scout_gold: [0, 1_000_000],
  upkeep_soldier_food: [0, 1_000_000],
  upkeep_soldier_gold: [0, 1_000_000],
  upkeep_scout_food: [0, 1_000_000],
  upkeep_scout_gold: [0, 1_000_000],
  supply_start_grain: [0, 1_000_000],
  supply_start_fish: [0, 1_000_000],
  supply_start_logs: [0, 1_000_000],
  supply_start_stone: [0, 1_000_000],
  supply_start_ore: [0, 1_000_000],
  supply_start_gold: [0, 1_000_000],
  supply_start_food: [0, 1_000_000],
  supply_start_wood: [0, 1_000_000],
  supply_start_cut_stone: [0, 1_000_000],
  supply_start_metal: [0, 1_000_000],
  raider_hit_percent: [0, 100],
  attack_rough_penalty_percent: [0, 100],
  attack_town_penalty_percent: [0, 100],
  attack_hold_penalty_percent: [0, 100],
  shared_fight_bonus_percent: [0, 100],
  map_hold_spacing_hexes: [2, 30],
  map_capital_radius_hexes: [0, 20],
  map_outer_width_hexes: [1, 30],
  map_towns_per_domain: [0, 6],
  map_town_distance_hexes: [2, 10],
  map_outer_towns_per_domain: [0, 6],
  map_outer_town_min_steps: [1, 200],
  map_outer_town_max_steps: [1, 200],
  map_fair_market_percent: [0, 1000],
  map_fair_town_percent: [0, 1000],
  map_fair_outer_percent: [0, 1000],
  map_fair_edge_percent: [0, 1000],
  build_range_hexes: [1, 10],
  map_stone_deposits: [0, 100],
  map_ore_deposits: [0, 100],
  map_gold_deposits: [0, 100],
  map_deposit_min_percent: [0, 100],
  map_timber_spots: [0, 20],
  map_start_timber_spots: [0, 20],
  map_fish_spots: [0, 20],
  map_start_fish_spots: [0, 20],
  map_farm_room: [0, 20],
  map_worth_deposit: [0, 1000],
  map_worth_timber: [0, 1000],
  map_worth_fish: [0, 1000],
  map_worth_farm: [0, 1000],
  map_fair_worth_percent: [0, 1000],
  map_candidates: [1, 1000],
  map_candidates_max: [1, 3000],
  map_outward_pull: [0, 3],
  map_forest_percent: [0, 100],
  map_forest_min_hexes: [1, 200],
  map_forest_max_hexes: [1, 200],
  map_mountain_percent: [0, 100],
  map_range_min_length: [1, 80],
  map_range_max_length: [1, 80],
  map_range_hill_percent: [0, 100],
  map_hill_group_percent: [0, 100],
  map_hill_group_min_hexes: [1, 200],
  map_hill_group_max_hexes: [1, 200],
  map_lake_percent: [0, 100],
  map_lake_min_hexes: [1, 200],
  map_lake_max_hexes: [1, 200],
  map_rivers_per_1000_edge_hexes: [0, 100],
  map_river_min_length_percent: [1, 200],
  map_river_max_length_percent: [1, 200],
  map_river_width: [1, 3],
  map_bridge_max_hexes: [1, 10],
  map_bridge_detour_hexes: [0, 10],
  map_starting_scouts: [0, 10],
  map_starting_soldiers: [0, 10],
};

/** The smallest and largest of a size: the first may not be above the second. */
const SIZES: readonly (readonly [keyof Ruleset, keyof Ruleset])[] = [
  ["map_outer_town_min_steps", "map_outer_town_max_steps"],
  ["map_start_timber_spots", "map_timber_spots"],
  ["map_start_fish_spots", "map_fish_spots"],
  ["map_candidates", "map_candidates_max"],
  ["supply_start_grain", "supply_cap_grain"],
  ["supply_start_fish", "supply_cap_fish"],
  ["supply_start_logs", "supply_cap_logs"],
  ["supply_start_stone", "supply_cap_stone"],
  ["supply_start_ore", "supply_cap_ore"],
  ["supply_start_gold", "supply_cap_gold"],
  ["supply_start_food", "supply_cap_food"],
  ["supply_start_wood", "supply_cap_wood"],
  ["supply_start_cut_stone", "supply_cap_cut_stone"],
  ["supply_start_metal", "supply_cap_metal"],
  ["map_forest_min_hexes", "map_forest_max_hexes"],
  ["map_range_min_length", "map_range_max_length"],
  ["map_hill_group_min_hexes", "map_hill_group_max_hexes"],
  ["map_lake_min_hexes", "map_lake_max_hexes"],
  ["map_river_min_length_percent", "map_river_max_length_percent"],
];

export class RulesetError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Invalid ruleset: ${problems.join("; ")}`);
    this.name = "RulesetError";
    this.problems = problems;
  }
}

/** Validates an untrusted value (a creation override or a stored value) and returns a Ruleset. Reports every problem. */
export function parseRuleset(raw: unknown): Ruleset {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new RulesetError(["ruleset must be an object"]);
  }
  const record = raw as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(record)) {
    if (!(KEYS as string[]).includes(key)) {
      problems.push(`unknown setting "${key}"`);
    }
  }
  for (const key of KEYS) {
    const value = record[key];
    const [min, max] = RANGES[key] ?? [1, 1_000_000];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
      problems.push(`${key} must be a whole number from ${String(min)} to ${String(max)}`);
    }
  }
  for (const [smallest, largest] of SIZES) {
    const [min, max] = [record[smallest], record[largest]];
    if (typeof min === "number" && typeof max === "number" && min > max) {
      problems.push(`${smallest} must be at most ${largest}`);
    }
  }
  const [batch, stay] = [record["raider_batch_hours"], record["raider_stay_hours"]];
  if (typeof batch === "number" && typeof stay === "number" && batch >= 1 && stay % batch !== 0) {
    // Otherwise a raider leaving would move the revision at a time when nothing else does, and tell of a hidden one.
    problems.push("raider_stay_hours must be a whole multiple of raider_batch_hours");
  }
  const raid = record["raid_interval_hours"];
  if (typeof batch === "number" && typeof raid === "number" && batch >= 1 && raid % batch !== 0) {
    // As for the stay: a raid, or its damage, off the batch times would tell of a hidden raider.
    problems.push("raid_interval_hours must be a whole multiple of raider_batch_hours");
  }
  for (const key of [
    "soldier_hit_percent",
    "raider_hit_percent",
    "attack_rough_penalty_percent",
    "attack_town_penalty_percent",
    "attack_hold_penalty_percent",
    "shared_fight_bonus_percent",
  ] as const) {
    const chance = record[key];
    if (typeof chance === "number" && Number.isSafeInteger(chance) && chance % 10 !== 0) {
      problems.push(`${key} must be a multiple of 10: the dice have ten sides`);
    }
  }
  const road = record["road_time_percent"];
  if (typeof road === "number" && road > 100 && road <= 1_000_000) {
    problems.push("road_time_percent must be at most 100: a road never slows travel");
  }
  const rough = record["rough_terrain_time_percent"];
  if (typeof rough === "number" && Number.isSafeInteger(rough) && rough >= 1 && rough < 100) {
    problems.push("rough_terrain_time_percent must be at least 100: rough ground is never faster than open ground");
  }
  const roughIntel = record["rough_intel_time_percent"];
  if (typeof roughIntel === "number" && Number.isSafeInteger(roughIntel) && roughIntel >= 1 && roughIntel < 100) {
    problems.push(
      "rough_intel_time_percent must be at least 100: rough ground is never scouted faster than open ground",
    );
  }
  const clock = record["town_wagon_interval_hours"];
  if (typeof clock === "number" && Number.isSafeInteger(clock) && clock >= 1 && 3 % clock !== 0) {
    // Every request setting is a multiple of 3 hours, and a request leaves only at one of the towns' moments.
    problems.push("town_wagon_interval_hours must be 1 or 3");
  }
  const start = record["town_request_start_hours"];
  if (typeof start === "number" && ![0, 3, 6, 12, 24].includes(start)) {
    problems.push("town_request_start_hours must be 0, 3, 6, 12 or 24");
  }
  if (problems.length > 0) {
    throw new RulesetError(problems);
  }
  return record as unknown as Ruleset;
}

/**
 * Validates the ruleset stored on a game. One of another version is refused as a whole, naming the two versions,
 * instead of by the settings it lacks or has too many of.
 */
export function parseStoredRuleset(raw: unknown): Ruleset {
  const version = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)["version"] : undefined;
  if (typeof version === "number" && version !== DEFAULT_RULESET.version) {
    throw new RulesetError([
      `ruleset version ${String(version)} is not supported: this server reads version ${String(DEFAULT_RULESET.version)}`,
    ]);
  }
  return parseRuleset(raw);
}

/** The defaults of a game of `players` players with `overrides` applied, validated. */
export function resolveRuleset(
  overrides: Partial<Ruleset> = {},
  players: PlayerCount = DEFAULT_PLAYER_COUNT,
): Ruleset {
  return parseRuleset({ ...defaultRuleset(players), ...overrides });
}
