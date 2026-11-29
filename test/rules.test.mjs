import assert from 'node:assert/strict';
import { placeMines, pickLive, Game, mulberry32 } from '../src/rules.js';

const area = { minX: -49, maxX: 49, minZ: -49, maxZ: 49 };
const R = 0.557; // example plate radius, only used by this test
const GAP = 1.0;

// determinism
const a = placeMines({ seed: 7, count: 120, ...area, footprintRadius: R, gap: GAP });
const b = placeMines({ seed: 7, count: 120, ...area, footprintRadius: R, gap: GAP });
assert.deepEqual(a, b);
const c = placeMines({ seed: 8, count: 120, ...area, footprintRadius: R, gap: GAP });
assert.notDeepEqual(a, c);

// no overlap, inside bounds, many seeds, many sizes
for (const count of [1, 40, 120, 250, 600]) {
  for (let seed = 1; seed <= 25; seed++) {
    const m = placeMines({ seed, count, ...area, footprintRadius: R, gap: GAP });
    assert.equal(m.length, count);
    for (let i = 0; i < m.length; i++) {
      assert.ok(m[i].x - R >= area.minX && m[i].x + R <= area.maxX, 'x inside');
      assert.ok(m[i].z - R >= area.minZ && m[i].z + R <= area.maxZ, 'z inside');
      for (let j = i + 1; j < m.length; j++) {
        const d = Math.hypot(m[i].x - m[j].x, m[i].z - m[j].z);
        assert.ok(d >= 2 * R + GAP - 1e-9, `overlap ${i}/${j} d=${d}`);
      }
    }
  }
}

// impossible layout throws instead of returning a partial one
assert.throws(() => placeMines({ seed: 1, count: 500, minX: 0, maxX: 6, minZ: 0, maxZ: 6, footprintRadius: R, gap: GAP }));
assert.throws(() => placeMines({ seed: 1, count: 1, minX: 0, maxX: 1, minZ: 0, maxZ: 1, footprintRadius: R, gap: GAP }));
assert.throws(() => placeMines({ seed: 1, count: 3, minX: NaN, maxX: 6, minZ: 0, maxZ: 6, footprintRadius: R, gap: GAP }));

// live picking
const live = pickLive({ seed: 3, count: 120, live: 6 });
assert.equal(live.size, 6);
for (const i of live) assert.ok(i >= 0 && i < 120);
assert.deepEqual([...pickLive({ seed: 3, count: 120, live: 6 })], [...live]);
assert.throws(() => pickLive({ seed: 3, count: 10, live: 0 }));
assert.throws(() => pickLive({ seed: 3, count: 10, live: 11 }));

// roughly uniform live selection
const hits = new Array(20).fill(0);
for (let s = 0; s < 4000; s++) for (const i of pickLive({ seed: s, count: 20, live: 2 })) hits[i]++;
for (const h of hits) assert.ok(h > 300 && h < 500, `live skew ${h}`);

// game flow
const g = new Game({ mineCount: 5, liveSet: new Set([3]) });
assert.equal(g.turn, 0);
assert.equal(g.risk, 1 / 5);
assert.throws(() => g.resolve(1, 0), /turn/);
assert.throws(() => g.resolve(0, 9), /no such mine/);
g.apply(g.resolve(0, 0));
assert.equal(g.turn, 1);
assert.equal(g.unpressed, 4);
assert.throws(() => g.resolve(1, 0), /already cleared/);
g.apply(g.resolve(1, 1));
assert.equal(g.turn, 0);
const boom = g.resolve(0, 3);
assert.equal(boom.boom, true);
assert.equal(g.turn, 0, 'resolve must not mutate');
g.apply(boom);
assert.equal(g.over, true);
assert.equal(g.loser, 0);
assert.equal(g.winner, 1);
assert.throws(() => g.resolve(1, 2), /over/);

// PRNG range
const r = mulberry32(1);
for (let i = 0; i < 1000; i++) { const v = r(); assert.ok(v >= 0 && v < 1); }

console.log('rules tests passed');
