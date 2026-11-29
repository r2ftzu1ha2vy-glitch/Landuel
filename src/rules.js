// Pure rules for Landmine Duel. No DOM, no three.js, so node can test it.
// Units are metres on the XZ plane (Y is up, same as the GLB files).

/** Small deterministic PRNG, returns floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Scatter `count` mines inside the rectangle [minX,maxX] x [minZ,maxZ].
 * Every mine plate (a disc of `footprintRadius`) stays fully inside the
 * rectangle, and the free gap between any two plates is at least `gap`,
 * so no two mines can overlap. Throws if the layout cannot be completed;
 * a partial layout is never returned.
 */
export function placeMines({ seed, count, minX, maxX, minZ, maxZ, footprintRadius, gap, maxTriesPerMine = 600 }) {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('count must be a non-negative integer');
  if (![minX, maxX, minZ, maxZ, footprintRadius, gap].every(Number.isFinite)) throw new RangeError('non-finite placement input');
  if (footprintRadius <= 0 || gap < 0) throw new RangeError('footprintRadius must be > 0 and gap >= 0');
  const x0 = minX + footprintRadius;
  const x1 = maxX - footprintRadius;
  const z0 = minZ + footprintRadius;
  const z1 = maxZ - footprintRadius;
  if (!(x1 > x0 && z1 > z0)) throw new RangeError('area is too small for a mine plate');

  const minDist = 2 * footprintRadius + gap;
  const minDist2 = minDist * minDist;
  const cols = Math.floor((x1 - x0) / minDist) + 1;
  const rows = Math.floor((z1 - z0) / minDist) + 1;
  const grid = new Map(); // cell key -> array of indices
  const cellOf = (x, z) => [Math.floor((x - x0) / minDist), Math.floor((z - z0) / minDist)];
  const rng = mulberry32(seed);
  const mines = [];

  for (let i = 0; i < count; i++) {
    let placed = false;
    for (let attempt = 0; attempt < maxTriesPerMine && !placed; attempt++) {
      const x = x0 + rng() * (x1 - x0);
      const z = z0 + rng() * (z1 - z0);
      const [cx, cz] = cellOf(x, z);
      let clear = true;
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(cols, cx + 1) && clear; gx++) {
        for (let gz = Math.max(0, cz - 1); gz <= Math.min(rows, cz + 1) && clear; gz++) {
          const bucket = grid.get(gx * 100003 + gz);
          if (!bucket) continue;
          for (const j of bucket) {
            const dx = mines[j].x - x;
            const dz = mines[j].z - z;
            if (dx * dx + dz * dz < minDist2) { clear = false; break; }
          }
        }
      }
      if (!clear) continue;
      mines.push({ x, z, yaw: rng() * Math.PI * 2 });
      const key = cx * 100003 + cz;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(i);
      placed = true;
    }
    if (!placed) throw new Error(`could not place mine ${i + 1} of ${count}; reduce the count or the gap`);
  }
  return mines;
}

/** Choose which mine indices are live (they explode). Returns a Set. */
export function pickLive({ seed, count, live }) {
  if (!Number.isInteger(count) || !Number.isInteger(live) || live < 1 || live > count) {
    throw new RangeError('live must be an integer from 1 to count');
  }
  const rng = mulberry32(seed);
  const idx = Array.from({ length: count }, (_, i) => i);
  for (let i = 0; i < live; i++) {
    const j = i + Math.floor(rng() * (count - i));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return new Set(idx.slice(0, live));
}

/**
 * Turn engine. One step on a mine is one turn.
 * safe mine -> it is cleared, the other player moves.
 * live mine -> the player who stepped on it loses.
 */
export class Game {
  constructor({ mineCount, liveSet, firstPlayer = 0 }) {
    if (!Number.isInteger(mineCount) || mineCount < 1) throw new RangeError('mineCount must be >= 1');
    if (!(liveSet instanceof Set) || liveSet.size < 1 || liveSet.size > mineCount) throw new RangeError('bad liveSet');
    for (const i of liveSet) if (!Number.isInteger(i) || i < 0 || i >= mineCount) throw new RangeError('liveSet index out of range');
    this.mineCount = mineCount;
    this.liveSet = liveSet;
    this.turn = firstPlayer;
    this.cleared = new Set();
    this.over = false;
    this.loser = null;
    this.winner = null;
  }

  get liveCount() { return this.liveSet.size; }
  get unpressed() { return this.mineCount - this.cleared.size; }
  /** Chance that the next mine stepped on is live, assuming a blind pick. */
  get risk() { return this.over ? 0 : this.liveCount / this.unpressed; }

  /** Returns null when the press is legal, otherwise a reason string. */
  check(player, idx) {
    if (this.over) return 'game is over';
    if (player !== this.turn) return 'not this player\'s turn';
    if (!Number.isInteger(idx) || idx < 0 || idx >= this.mineCount) return 'no such mine';
    if (this.cleared.has(idx)) return 'mine already cleared';
    return null;
  }

  /** Decide what a press does without changing state. */
  resolve(player, idx) {
    const why = this.check(player, idx);
    if (why) throw new Error(why);
    return { idx, player, boom: this.liveSet.has(idx) };
  }

  /** Commit a result from resolve(). */
  apply(res) {
    const why = this.check(res.player, res.idx);
    if (why) throw new Error(why);
    if (res.boom) {
      this.over = true;
      this.loser = res.player;
      this.winner = 1 - res.player;
    } else {
      this.cleared.add(res.idx);
      this.turn = 1 - this.turn;
    }
    return this;
  }
}
