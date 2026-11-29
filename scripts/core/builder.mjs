/** Подбор врагов под заказанную сложность. Чистые функции; случай — через rng. */

import { rate, targetWindow } from "./difficulty.mjs";

export const COMPOSITIONS = ["boss", "bossMinions", "equals", "horde"];

const pick = (list, rng) => list[Math.floor(rng() * list.length)];

function shuffled(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * @param {object} o
 *   pool [{uuid,key,cr,xp,type}], thresholds, rules, partySize, target, composition,
 *   locked [{uuid,key,xp,qty}], count (сколько вариантов), rng, avgLevel
 * @returns {{foes:[{entry,qty,locked}], rating, inside:boolean}[]}
 */
export function buildVariants(o) {
  const { pool, thresholds, rules = "2024", partySize, target, composition, locked = [], count = 5, rng = Math.random, relief = 0 } = o;
  const win = targetWindow(target, thresholds, rules);
  if (!(win.max > 0)) return [];
  // Сколько врагов нужно на деле: окно плюс то, что оттянут союзники
  const raw = { aim: win.aim + relief, max: win.max + relief };
  const lockedFoes = locked.map((l) => ({ entry: l, qty: l.qty, locked: true }));
  const lockedKeys = new Set(locked.map((l) => l.key));
  const usable = pool.filter((e) => e.xp > 0 && !lockedKeys.has(e.key));
  const rateOf = (foes) => rate([...lockedFoes, ...foes].map((f) => ({ xp: f.entry.xp, qty: f.qty })), thresholds, rules, partySize, relief);

  // Сколько взять существа, чтобы попасть ближе всего к желаемому
  const bestQty = (entry, base, min, max) => {
    let best = null;
    for (let q = min; q <= max; q++) {
      const foes = [...base, { entry, qty: q }];
      const d = Math.abs(rateOf(foes).value - win.aim);
      if (!best || d < best.d) best = { foes, d };
      else if (rateOf(foes).value > win.max) break;
    }
    return best?.foes ?? null;
  };

  const lockedValue = rateOf([]).value;
  const room = raw.max - (lockedFoes.length ? lockedValue + relief : 0);
  const fits = usable.filter((e) => e.xp <= Math.max(room, 0) || (rules === "2014" && e.xp <= raw.max));

  // Именные существа — только поодиночке
  const crowd = fits.filter((e) => !e.unique);

  const found = [];
  const seen = new Set();
  const push = (foes) => {
    if (!foes) return;
    const r = rateOf(foes);
    const inside = r.value >= win.min && r.value <= win.max;
    const sig = foes.map((f) => `${f.entry.key}x${f.qty}`).sort().join("|");
    if (seen.has(sig)) return;
    seen.add(sig);
    found.push({ foes: [...lockedFoes, ...foes], rating: r, inside, miss: inside ? 0 : Math.min(Math.abs(r.value - win.min), Math.abs(r.value - win.max)) });
  };

  if (lockedFoes.length && lockedValue >= win.min && lockedValue <= win.max) push([]);

  // С закреплёнными главный враг уже есть — добираем остаток свитой
  const hasBoss = lockedFoes.some((f) => f.entry.xp * f.qty >= raw.aim * 0.4);

  if (composition === "boss") {
    if (!hasBoss) for (const e of shuffled(fits, rng).slice(0, 400)) push([{ entry: e, qty: 1 }]);
    else for (const e of shuffled(fits, rng).slice(0, 200)) push(bestQty(e, [], 1, 1));
  } else if (composition === "bossMinions") {
    // По правилам 2014 свита умножает и опыт босса, поэтому босс берётся скромнее
    const [lo, hi] = rules === "2014" ? [0.2, 0.55] : [0.4, 0.85];
    const bosses = hasBoss ? [null] : shuffled(fits.filter((e) => e.xp >= raw.aim * lo && e.xp <= raw.aim * hi), rng).slice(0, 220);
    for (const b of bosses.length ? bosses : [null]) {
      if (!b && !hasBoss) continue;
      const bx = b?.xp ?? Math.max(...lockedFoes.map((f) => f.entry.xp));
      const bt = b?.type ?? lockedFoes[0]?.entry.type;
      const minions = crowd.filter((e) => e !== b && e.xp <= bx / 3 && e.xp >= bx * 0.02);
      const kin = shuffled(minions.filter((e) => e.type === bt), rng);
      const other = shuffled(minions.filter((e) => e.type !== bt), rng);
      // Свита чаще того же типа, что босс
      const order = kin.length && rng() < 0.75 ? [...kin, ...other] : [...other, ...kin];
      for (const m of order.slice(0, b ? 12 : 120)) push(bestQty(m, b ? [{ entry: b, qty: 1 }] : [], 2, 8));
    }
  } else if (composition === "equals") {
    const hi = Math.max(2, Math.min(partySize + 1, 6));
    for (const e of shuffled(crowd, rng).slice(0, 400)) {
      const one = bestQty(e, [], 2, hi);
      push(one);
      // Два вида близкой опасности
      const peer = pick(crowd.filter((x) => x !== e && Math.abs(x.xp - e.xp) <= e.xp * 0.3 && x.type === e.type), rng);
      if (peer) push(bestQty(peer, [{ entry: e, qty: 1 }], 1, hi - 1));
    }
  } else if (composition === "horde") {
    for (const e of shuffled(crowd, rng).slice(0, 400)) push(bestQty(e, [], Math.max(5, partySize + 1), 14));
  }

  // Сначала попавшие в окно; главные враги в вариантах не повторяются
  const mainKey = (v) => v.foes.filter((f) => !f.locked).sort((a, b) => b.entry.xp - a.entry.xp)[0]?.entry.key ?? "locked";
  const ordered = [
    ...shuffled(found.filter((v) => v.inside), rng),
    ...found.filter((v) => !v.inside).sort((a, b) => a.miss - b.miss)
  ];
  const out = [];
  const used = new Set();
  for (const v of ordered) {
    const k = mainKey(v);
    if (used.has(k)) continue;
    if (!v.inside && out.some((x) => x.inside)) break;
    used.add(k);
    out.push(v);
    if (out.length >= count) break;
  }
  return out;
}

/**
 * VS: на месте уже дерутся. К каждой группе союзников подбираются враги посильнее.
 * allyPool [{key,xp,...}], lockedAllies — закреплённые; reliefShare — доля опыта союзника, которую он оттягивает
 */
export function buildVsVariants(o) {
  const { allyPool, lockedAllies = [], reliefShare = 0.5, thresholds, rules = "2024", target, locked = [], count = 5, rng = Math.random } = o;
  const win = targetWindow(target, thresholds, rules);
  if (!(win.max > 0)) return [];
  const busy = new Set([...locked, ...lockedAllies].map((x) => x.key));
  const groups = [];
  if (lockedAllies.length) groups.push(lockedAllies.map((e) => ({ entry: e, qty: e.qty, locked: true, side: "ally" })));
  else {
    // Союзники заметны, но боя за отряд не выигрывают: 15–60 % от желаемого опыта
    const min = win.aim * 0.15, max = win.aim * 0.6;
    for (const e of shuffled(allyPool, rng)) {
      if (!(e.xp > 0) || busy.has(e.key)) continue;
      const qtys = [1, 2, 3, 4].filter((q) => (q === 1 || !e.unique) && e.xp * q >= min && e.xp * q <= max);
      if (qtys.length) groups.push([{ entry: e, qty: pick(qtys, rng), locked: false, side: "ally" }]);
      if (groups.length >= 24) break;
    }
  }
  const out = [];
  const per = Math.max(2, Math.ceil(count / Math.max(groups.length, 1)));
  for (const allies of groups) {
    const allyXp = allies.reduce((n, a) => n + a.entry.xp * a.qty, 0);
    const keys = new Set(allies.map((a) => a.entry.key));
    const list = buildVariants({ ...o, pool: o.pool.filter((e) => !keys.has(e.key)), relief: Math.round(allyXp * reliefShare), count: per });
    for (const v of list) out.push({ ...v, foes: [...v.foes, ...allies], allyXp });
  }
  return [...shuffled(out.filter((v) => v.inside), rng), ...out.filter((v) => !v.inside).sort((a, b) => a.miss - b.miss)].slice(0, count);
}

/** Замена одного врага: близкий опыт, та же ступень сложности, если получится */
export function replacementFor({ pool, foes, index, thresholds, rules = "2024", partySize, exclude = [], rng = Math.random }) {
  const cur = foes[index];
  const keys = new Set([...foes.map((f) => f.entry.key), ...exclude]);
  const now = rate(foes.map((f) => ({ xp: f.entry.xp, qty: f.qty })), thresholds, rules, partySize).label;
  const scored = pool.filter((e) => e.xp > 0 && !keys.has(e.key)).map((e) => {
    const next = foes.map((f, i) => ({ xp: i === index ? e.xp : f.entry.xp, qty: f.qty }));
    const same = rate(next, thresholds, rules, partySize).label === now;
    return { e, d: Math.abs(e.xp - cur.entry.xp) / Math.max(cur.entry.xp, 1) + (same ? 0 : 1) };
  }).sort((a, b) => a.d - b.d);
  if (!scored.length) return null;
  const near = scored.filter((s) => s.d <= scored[0].d + 0.15).slice(0, 12);
  return pick(near, rng).e;
}
