/**
 * The hexes of a map being generated, numbered so that the generator's searches work on arrays instead of building
 * ids and objects (#368). The rules (which hops can be made, what is rough, how long a hop takes) are the caller's.
 */
import type { Hex, MapTerrain } from "./mapgen.ts";

export class HexGrid {
  /** Every hex of the map, in the map's order; a hex's number is its place here. */
  readonly hexes: readonly Hex[];
  /** The space id of each hex. */
  readonly ids: readonly string[];
  /** Six entries for each hex: its neighbours in the order of the directions given, -1 off the map. */
  readonly around: Int32Array;
  private readonly radius: number;
  private readonly cells: Int32Array;
  private readonly numbers: ReadonlyMap<string, number>;

  constructor(
    radius: number,
    hexes: readonly Hex[],
    ids: readonly string[],
    directions: readonly (readonly [number, number])[],
  ) {
    this.radius = radius;
    this.hexes = hexes;
    this.ids = ids;
    this.cells = new Int32Array((2 * radius + 1) ** 2).fill(-1);
    hexes.forEach((hex, index) => {
      this.cells[this.cell(hex.q, hex.r)] = index;
    });
    this.numbers = new Map(ids.map((id, index) => [id, index]));
    this.around = new Int32Array(6 * hexes.length);
    hexes.forEach((hex, index) => {
      directions.forEach(([q, r], direction) => {
        this.around[6 * index + direction] = this.find(hex.q + q, hex.r + r);
      });
    });
  }

  private cell(q: number, r: number): number {
    return (q + this.radius) * (2 * this.radius + 1) + r + this.radius;
  }

  private find(q: number, r: number): number {
    const inside = Math.abs(q) <= this.radius && Math.abs(r) <= this.radius;
    return inside ? (this.cells[this.cell(q, r)] as number) : -1;
  }

  /** The number of a hex on the map. */
  of(hex: Hex): number {
    return this.find(hex.q, hex.r);
  }

  /** The number of the hex with a space id on the map. */
  numberOf(id: string): number {
    return this.numbers.get(id) as number;
  }
}

/** A binary heap of whole numbers, smallest first. */
class Heap {
  private readonly items: number[] = [];

  clear(): void {
    this.items.length = 0;
  }

  push(item: number): void {
    const items = this.items;
    let at = items.length;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if ((items[parent] as number) <= item) {
        break;
      }
      items[at] = items[parent] as number;
      at = parent;
    }
    items[at] = item;
  }

  pop(): number | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (top === undefined || last === undefined || items.length === 0) {
      return top;
    }
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= items.length) {
        break;
      }
      if (child + 1 < items.length && (items[child + 1] as number) < (items[child] as number)) {
        child += 1;
      }
      if ((items[child] as number) >= last) {
        break;
      }
      items[at] = items[child] as number;
      at = child;
    }
    items[at] = last;
    return top;
  }
}

/** Game milliseconds of one hop, by whether the hex entered is rough and whether the hop is along a road. */
export type HopTimes = (rough: boolean, road: boolean) => number;

/** Whether a hop can be made from one terrain to a neighbouring one, along a road or not. */
export type Crossing = (road: boolean, from: MapTerrain, to: MapTerrain) => boolean;

/**
 * Asks how long the fastest ways across a map take. Fill `terrain`, `rough` and the roads for the map as it is now,
 * then ask.
 */
export class TravelTimes {
  readonly terrain: MapTerrain[];
  readonly rough: Uint8Array;
  private readonly canCross: Crossing;
  private readonly grid: HexGrid;
  /** For each entry of `grid.around`, whether a road runs that way. */
  private readonly road: Uint8Array;
  /** The hop times, at `2 * rough + road`. */
  private readonly hops: readonly number[];
  private readonly best: Float64Array;
  private readonly wanted: Uint8Array;
  private readonly queue = new Heap();

  constructor(grid: HexGrid, hopTimes: HopTimes, canCross: Crossing) {
    this.grid = grid;
    this.canCross = canCross;
    this.terrain = new Array<MapTerrain>(grid.hexes.length).fill("open");
    this.rough = new Uint8Array(grid.hexes.length);
    this.road = new Uint8Array(grid.around.length);
    this.hops = [hopTimes(false, false), hopTimes(false, true), hopTimes(true, false), hopTimes(true, true)];
    this.best = new Float64Array(grid.hexes.length);
    this.wanted = new Uint8Array(grid.hexes.length);
  }

  clearRoads(): void {
    this.road.fill(0);
  }

  /** Lays a road between two neighbouring spaces. */
  addRoad(from: string, to: string): void {
    const ends = [this.grid.numberOf(from), this.grid.numberOf(to)] as const;
    for (const [at, next] of [ends, [ends[1], ends[0]] as const]) {
      for (let way = 6 * at; way < 6 * at + 6; way += 1) {
        if (this.grid.around[way] === next) {
          this.road[way] = 1;
        }
      }
    }
  }

  /** Whether the fastest way from `from` to every one of `targets` takes from `shortest` to `longest` milliseconds. */
  allWithin(from: string, targets: readonly string[], shortest: number, longest: number): boolean {
    const size = this.grid.hexes.length;
    let left = targets.length;
    this.wanted.fill(0);
    for (const target of targets) {
      this.wanted[this.grid.numberOf(target)] = 1;
    }
    const start = this.grid.numberOf(from);
    this.best.fill(Infinity);
    this.best[start] = 0;
    this.queue.clear();
    // An entry is its total time times the number of hexes, plus its hex.
    this.queue.push(start);
    while (left > 0) {
      const entry = this.queue.pop();
      if (entry === undefined) {
        return false;
      }
      const at = entry % size;
      const total = (entry - at) / size;
      if (total > longest) {
        return false;
      }
      if (total > (this.best[at] as number)) {
        continue;
      }
      if (this.wanted[at] === 1) {
        if (total < shortest) {
          return false;
        }
        this.wanted[at] = 0;
        left -= 1;
      }
      for (let way = 6 * at; way < 6 * at + 6; way += 1) {
        const next = this.grid.around[way] as number;
        const road = this.road[way] as number;
        if (next < 0 || !this.canCross(road === 1, this.terrain[at] as MapTerrain, this.terrain[next] as MapTerrain)) {
          continue;
        }
        const reached = total + (this.hops[2 * (this.rough[next] as number) + road] as number);
        if (reached < (this.best[next] as number)) {
          this.best[next] = reached;
          this.queue.push(reached * size + next);
        }
      }
    }
    return true;
  }
}
