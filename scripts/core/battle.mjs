/**
 * Бой по ходам, разыгранный много раз: кто кого, за сколько раундов и чего это стоит отряду.
 * Сложность выводится из исхода боя, а не из опыта врагов. Чистые функции; случайность с зерном —
 * один и тот же бой всегда даёт один и тот же ответ.
 */

import { turnMenu, itemStrikes, areaTargets, saveChance, failChance, hitChance, anyOf } from "./damage.mjs";
import { LABELS } from "./difficulty.mjs";

/** Генератор с зерном (mulberry32) */
export function seeded(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** До стольких существ одного вида разыгрываем поштучно; больше — каждый за нескольких */
const CAP = 12;
/** Дольше стольких раундов бой не тянем: две минуты — дольше заклинаний на минуту, толпа успевает навредить */
export const MAX_ROUNDS = 20;

const slotLevel = (key) => Number(/(\d+)\s*$/.exec(key)?.[1]) || 3;

/** Скольких достаёт то, что держится: зона вокруг заклинателя — всех рядом, из прочих зон враги выходят */
const repeatCount = (area, pool) => (!area ? 1 : area.type === "radius" ? areaTargets(area, pool) : Math.max(1, areaTargets(area, pool) - 1));

/** Ячейки персонажа по его ударам: {ключ запаса: сколько} */
function slotPools(enemy) {
  const out = new Map();
  for (const i of enemy?.items ?? []) {
    const p = i.pool;
    if (p?.key?.startsWith("slot.") && !out.has(p.key)) out.set(p.key, p.n);
  }
  return out;
}

/**
 * Разыграть бой runs раз.
 * @param {object} input
 *   units: [{key, name, side: "A"|"B", camp?, pc?, qty, hp — хиты к началу боя, max — потолок лечения, enemy — удары (null — не бьёт), body — цель,
 *            conc? — {share, items}: какая доля таких существ уже держит концентрацию на содействии и на каких заклинаниях,
 *            controls? — что выключает чужих поштучно (из содействия с discrete), slots? — ячейки {круг: число}, type? — вид существа}]
 *     A — отряд и те, кто за него; B — враги. Лагеря B с разным camp бьют и друг друга (отряд ни за кого).
 *   heal: {A, B} — сколько хитов сторона вылечит за бой, plannedRounds — за сколько раундов это лечение рассчитано
 *   runs, seed
 * @returns {object|null} сводка для персонажей отряда; used — что тратит запас или держится, сколько раз за бой в среднем; null — некому драться
 */
export function simulate(input) {
  const runs = Math.max(1, Math.round(input.runs ?? 300));
  const rnd = seeded(input.seed ?? 20261205);
  const units = [];
  for (const src of input.units ?? []) {
    if (!(src.qty > 0)) continue;
    const n = Math.min(src.qty, CAP);
    const mult = src.qty / n;
    const hp = Math.max(0, Number(src.hp) || 0);
    // Концентрацию, занятую содействием, держат первые из вида — столько, какая доля у содействия
    const busy = Math.round(Math.max(0, Math.min(1, src.conc?.share ?? 0)) * n);
    const concItems = new Set(src.conc?.items ?? []);
    for (let i = 0; i < n; i++) {
      const u = {
        src, key: src.key, name: src.name, side: src.side === "A" ? "A" : "B", camp: src.camp ?? null, pc: !!src.pc,
        kind: `${src.side}:${src.key}`, mult, hp0: hp * mult, cap: Math.max(Number(src.max) || 0, hp) * mult, enemy: src.enemy, body: src.body,
        concBlock: i < busy, concItems, controls: src.controls ?? [], slots: src.slots ?? {}, type: String(src.type ?? "").toLowerCase()
      };
      units.push(u);
      // Кого он может призвать: ждут в стороне без хитов, встают, когда заклинание сотворено
      const seen = new Set();
      for (const it of src.enemy?.items ?? []) {
        const sm = it.summon;
        if (!sm || seen.has(sm.key) || !(sm.body?.hp > 0)) continue;
        seen.add(sm.key);
        const k = Math.min(sm.count, 4), m = (sm.count / k) * mult;
        for (let j = 0; j < k; j++) {
          units.push({
            src: { key: `${src.key}>${sm.key}` }, key: `${src.key}>${sm.key}`, name: sm.name, side: u.side, camp: u.camp, pc: false,
            kind: `${src.side}:${src.key}>${sm.key}`, mult: m, hp0: sm.body.hp * m, cap: sm.body.hp * m, enemy: sm.enemy, body: sm.body,
            concBlock: true, concItems: new Set(), owner: u, summonKey: sm.key, ghost: !!sm.ghost, controls: [], slots: {}, type: ""
          });
        }
      }
    }
  }
  const pcs = units.filter((u) => u.pc && u.side === "A");
  const hostile = (a, b) => a.side !== b.side || (a.side === "B" && !!a.camp && !!b.camp && a.camp !== b.camp);
  if (!pcs.length || !units.some((u) => u.side === "B" && u.enemy)) return null;

  // Ход по цели — один раз на пару видов (и на то, чем цель выключена: по удержанному бьют с преимуществом)
  const heldBodies = new Map();
  const bodyNow = (t) => {
    if (!t.held) return t.body;
    const k = `${t.kind}#${t.held.ctl.id}`;
    let b = heldBodies.get(k);
    if (!b) {
      const p = t.held.ctl.patch ?? {};
      const auto = { ...(t.body.saveAuto ?? {}) };
      for (const [x, w] of Object.entries(p.saveAuto ?? {})) auto[x] = anyOf(auto[x], w);
      heldBodies.set(k, (b = { ...t.body, grantAdv: anyOf(t.body.grantAdv, p.grantAdv), critMelee: anyOf(t.body.critMelee, p.critMelee), saveAuto: auto }));
    }
    return b;
  };
  const heldKey = (t) => (t.held ? `#${t.held.ctl.id}` : "");
  const menus = new Map();
  const menu = (a, t) => {
    const k = `${a.kind}>${t.kind}${heldKey(t)}`;
    let m = menus.get(k);
    if (!m) menus.set(k, (m = turnMenu(a.enemy, bodyNow(t))));
    return m;
  };
  const strikesMemo = new Map();
  const strikesOf = (a, item, t) => {
    const k = `${a.kind}>${t.kind}${heldKey(t)}>${item.id}|${item.pool?.key ?? ""}`;
    if (!strikesMemo.has(k)) strikesMemo.set(k, itemStrikes(item, bodyNow(t)));
    return strikesMemo.get(k);
  };
  // Чем опасен каждый: отряд бьёт сперва тех, кто сильнее бьёт на единицу своих хитов
  const threat = new Map();
  for (const u of units) {
    if (threat.has(u.kind)) continue;
    const foes = [...new Map(units.filter((t) => hostile(u, t) && !t.ghost).map((t) => [t.kind, t])).values()];
    let v = 0;
    if (u.enemy) for (const t of foes) {
      const m = menu(u, t);
      v += ((m.main[0]?.expected ?? 0) + (m.bonus[0]?.expected ?? 0) + m.leg.reduce((n, s) => n + s.expected, 0)) * m.scale;
    }
    threat.set(u.kind, foes.length ? v / foes.length : 0);
  }
  // Сколько каждый бьёт за раунд без затрат
  const freeDpr = new Map();
  for (const u of units) {
    if (freeDpr.has(u.kind)) continue;
    const foes = [...new Map(units.filter((t) => hostile(u, t) && !t.ghost).map((t) => [t.kind, t])).values()];
    const free = (m) => (m.main.find((o) => !o.pool && !o.persist)?.expected ?? 0) * m.scale;
    freeDpr.set(u.kind, u.enemy && foes.length ? foes.reduce((s, t) => s + free(menu(u, t)), 0) / foes.length : 0);
  }

  // Ячейки персонажей: сколько их в начале и сколько ушло
  const slotsOf = new Map(pcs.map((u) => [u, slotPools(u.enemy)]));
  const slotWeight = (map) => [...map].reduce((n, [k, c]) => n + c * slotLevel(k), 0);
  const slotTotal = pcs.reduce((n, u) => n + slotWeight(slotsOf.get(u)), 0);

  const heal0 = { A: Math.max(0, input.heal?.A ?? 0), B: Math.max(0, input.heal?.B ?? 0) };
  const perRound = { A: heal0.A / Math.max(1, input.plannedRounds ?? 3), B: heal0.B / Math.max(1, input.plannedRounds ?? 3) };

  const acc = { win: 0, lose: 0, stall: 0, rounds: 0, lost: 0, down: 0, downs: 0, slots: 0, fell: new Map(pcs.map((u) => [u, 0])), used: new Map() };

  for (let run = 0; run < runs; run++) {
    for (const u of units) {
      u.hp = u.owner ? 0 : u.hp0;
      u.fell = false;
      u.target = null;
      u.pools = new Map();
      u.recharge = new Map();
      u.spentSlots = 0;
      // Длящиеся заклинания: {opt, conc, mode, left — ещё ходов, fresh — сотворено этим ходом}
      u.active = [];
      // Чем выключен: {ctl, by, rec, left, f — шанс провалить повторный спасбросок}
      u.held = null;
      u.legRes = Number(u.body?.legRes) || 0;
    }
    const up = (u) => u.hp > 0;
    // Призванная сила без тела («Призрачное оружие») бьёт, но её не бьют и бой она не держит; изгнанного нет на поле
    const stands = (u) => up(u) && !u.ghost && !u.held?.ctl.gone;
    const foesOf = (u) => units.filter((t) => stands(t) && hostile(u, t));
    // Изгнанный вернётся, когда кончится заклинание: бой не окончен, пока он есть
    const present = (u) => up(u) && !u.ghost;
    const over = () => !units.some((u) => u.side === "A" && present(u)) || !units.some((t) => t.side === "B" && present(t));
    // Порядок ходов: случайная инициатива на весь бой
    const order = units.slice();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const pick = (u) => {
      const list = foesOf(u);
      if (!list.length) return null;
      if (u.side === "A") {
        // Отряд и союзники сосредотачивают удары: опасный и почти добитый — первым.
        // Спящего не будят, пока есть кого бить; удержанного добивают — по нему криты
        let best = null, score = -1;
        for (const t of list) {
          const s = (threat.get(t.kind) + 1) / Math.max(1, t.hp) * (t.held?.ctl.wake ? 0.02 : t.held ? 1.5 : 1);
          if (s > score) { score = s; best = t; }
        }
        return best;
      }
      // Враги вцепляются в случайного и бьют его, пока не свалят
      if (u.target && stands(u.target) && hostile(u, u.target)) return u.target;
      u.target = list[Math.floor(rnd() * list.length)];
      return u.target;
    };
    const left = (u, pool) => (pool ? (u.pools.get(pool.key) ?? pool.n) : Infinity);
    const spend = (u, pool) => {
      if (!pool) return;
      u.pools.set(pool.key, left(u, pool) - 1);
      if (pool.recharge > 0) u.recharge.set(pool.key, pool);
      if (u.pc && pool.key.startsWith("slot.")) u.spentSlots += slotLevel(pool.key);
    };
    // Заклинание кончилось: призванные исчезают, выключенные им приходят в себя
    const drop = (u, gone) => {
      const keep = [];
      for (const a of u.active) {
        if (!gone(a)) { keep.push(a); continue; }
        for (const x of a.spawned ?? []) x.hp = 0;
        for (const x of a.victims ?? []) if (x.held?.rec === a) x.held = null;
      }
      u.active = keep;
    };
    // raw — один удар одного существа: от него спасбросок концентрации
    const hurt = (t, dmg, raw = dmg) => {
      if (!(dmg > 0) || !up(t)) return;
      t.hp -= dmg;
      // Спящий и заворожённый приходят в себя от урона
      if (t.held?.ctl.wake) t.held = null;
      if (t.hp <= 0) {
        t.hp = 0;
        t.fell = true;
        t.held = null;
        drop(t, () => true);
        return;
      }
      if (t.active.some((a) => a.conc) && rnd() >= saveChance(t.body?.saves?.con ?? 0, Math.max(10, Math.floor(raw / 2)))) drop(t, (a) => a.conc);
    };
    const strike = (u, s, t) => {
      const r = rnd();
      const hit = r < s.p;
      let raw = hit ? s.hit : s.miss;
      // Двадцатка — тоже попадание: тот же бросок, самый удачный его край
      if (s.rare) for (const x of s.rare) if (r < x.p) raw += x.hit;
      hurt(t, raw * u.mult, raw);
      return hit && s.attack;
    };
    // Вариант хода: область накрывает нескольких, остальное бьёт одну цель и переходит на следующую, когда та падает.
    // cap — не больше стольких целей (из зоны, что держится, враги уходят)
    const resolve = (u, opt, t, cap = Infinity) => {
      let hitAny = false;
      const others = foesOf(u).filter((x) => x !== t);
      const n = Math.min(cap, opt.area ? areaTargets(opt.area, others.length + 1) : Math.min(opt.targets ?? 1, others.length + 1));
      if (n > 1 && opt.item) {
        const group = [t];
        for (let i = 0; i < n - 1 && others.length; i++) group.push(others.splice(Math.floor(rnd() * others.length), 1)[0]);
        for (const g of group) {
          const s = g === t ? opt.strikes[0] : strikesOf(u, opt.item, g);
          if (!s) continue;
          for (let k = 0; k < s.n; k++) if (up(g)) hitAny = strike(u, s, g) || hitAny;
        }
        return hitAny;
      }
      let cur = t;
      for (const s of opt.strikes) for (let k = 0; k < s.n; k++) {
        if (!up(cur)) {
          cur = pick(u);
          if (!cur) return hitAny;
        }
        hitAny = strike(u, s, cur) || hitAny;
      }
      return hitAny;
    };
    const worth = (o, count) => o.expected * (o.area ? areaTargets(o.area, count) : Math.min(o.targets ?? 1, count));
    // Сколько ещё раундов продлится бой: кто кого раньше добьёт, если бить без затрат
    const restOf = (u) => {
      let myHp = 0, myDpr = 0, foeHp = 0, foeDpr = 0;
      for (const x of units) {
        if (!up(x)) continue;
        const hp = x.ghost ? 0 : x.hp;
        if (hostile(u, x)) { foeHp += hp; foeDpr += freeDpr.get(x.kind) * x.mult; }
        else { myHp += hp; myDpr += freeDpr.get(x.kind) * x.mult; }
      }
      return Math.min(foeHp / Math.max(1, myDpr), myHp / Math.max(1, foeDpr));
    };
    const freeBest = (list, count) => list.reduce((n, o) => (o.pool || o.persist || o.repeat ? n : Math.max(n, worth(o, count))), 0);
    // Длящееся заклинание стоит своего первого удара и того, что набьёт потом, за вычетом того, что заняло бы его место
    const later = (u, o, m, count, t) => {
      const p = o.persist;
      let per = 0;
      if (p.mode === "summon") {
        // Призванные бьют сами с этого же раунда
        const kin = `${u.side}:${u.key}>${o.summon.key}`;
        per = (freeDpr.get(kin) ?? 0) * o.summon.count * u.mult;
        const rest = Math.max(0, Math.min(p.rounds - 1, MAX_ROUNDS - round, restOf(u) - 1));
        return per * (1 + rest) * (p.conc ? 0.8 : 1);
      }
      if (p.mode === "auto") for (const g of p.again) per += g.s.expected * repeatCount(g.s.area, count);
      else {
        const best = p.again.reduce((n, g) => Math.max(n, g.s.expected * repeatCount(g.s.area, count)), 0);
        per = Math.max(0, best - freeBest(p.mode === "bonus" ? m.bonus : m.main, count));
      }
      if (!(per > 0)) return 0;
      const rest = Math.max(0, Math.min(p.rounds - 1, MAX_ROUNDS - round, restOf(u) - 1));
      const now = p.mode === "auto" && !o.strikes.length ? 1 : 0;
      return per * (now + rest) * (p.conc ? 0.8 : 1);
    };
    const canCast = (u, o) => {
      if (o.persist.conc) return !u.active.some((a) => a.conc) && (!u.concBlock || u.concItems.has(o.item.id));
      return !u.active.some((a) => a.opt.item.id === o.item.id);
    };
    // Ячейки и запасы персонажи берегут, когда враги и так лягут за раунд или когда весь остаток боя
    // без затрат обойдётся отряду меньше чем в десятую часть его хитов
    const thrifty = (u) => {
      let myHp = 0, myDpr = 0, foeHp = 0, foeThreat = 0;
      for (const x of units) {
        if (!up(x)) continue;
        const hp = x.ghost ? 0 : x.hp;
        if (hostile(u, x)) { foeHp += hp; foeThreat += threat.get(x.kind) * x.mult; }
        else { myHp += hp; myDpr += freeDpr.get(x.kind) * x.mult; }
      }
      return foeHp < myDpr || foeThreat * foeHp / Math.max(1, myDpr) < 0.1 * myHp;
    };
    const choose = (u, list, t, m) => {
      const foes = foesOf(u), count = foes.length;
      const save = u.pc && list.some((o) => o.pool) && thrifty(u);
      let best = null, value = 0;
      for (const o of list) {
        if (left(u, o.pool) <= 0 || (save && o.pool)) continue;
        let v = o.control ? o.value : worth(o, count);
        if (o.persist) {
          if (!canCast(u, o)) continue;
          v += later(u, o, m, count, t);
        }
        if (v > value) { value = v; best = o; }
      }
      return best;
    };
    // Повторы длящихся, что идут действием или бонусным: варианты без затрат
    const repeats = (u, mode, t) => {
      const out = [];
      for (const a of u.active) {
        if (a.mode !== mode || a.fresh) continue;
        for (const g of a.opt.persist.again) {
          const s = strikesOf(u, g.item, t);
          if (s) out.push({ item: g.item, strikes: [s], pool: null, expected: s.expected, area: s.area, targets: s.targets, repeat: a });
        }
      }
      return out;
    };
    // Само бьёт каждый раунд: зона вокруг заклинателя достаёт всех рядом, из остальных враги выходят
    const autoHit = (u, a) => {
      for (const g of a.opt.persist.again) {
        const t = pick(u);
        if (!t) return;
        const s = strikesOf(u, g.item, t);
        if (s) resolve(u, { item: g.item, strikes: [s], area: s.area, targets: s.targets }, t, repeatCount(s.area, foesOf(u).length));
      }
    };
    // Ячейка для выключающего заклинания: младшая из оставшихся не ниже его круга
    const slotPool = (u, level) => {
      for (let l = Math.max(1, level); l <= 9; l++) {
        const n = Number(u.slots?.[l]) || 0;
        const pool = { key: `slot.spell${l}`, n };
        if (n > 0 && left(u, pool) > 0) return pool;
      }
      return null;
    };
    // Выключить цель на k раундов из оставшихся R — всё равно что снять k/R её хитов
    const controls = (u, lane) => {
      const out = [];
      for (const c of u.controls) {
        if (c.timing !== lane) continue;
        const pool = c.pool ?? (c.slot ? slotPool(u, c.slot) : null);
        if ((c.pool || c.slot) && !(pool && left(u, pool) > 0)) continue;
        if (c.conc && (u.active.some((a) => a.conc) || (u.concBlock && !u.concItems.has(c.item)))) continue;
        const R = Math.max(1, Math.min(MAX_ROUNDS - round + 1, restOf(u)));
        const list = [];
        for (const t of foesOf(u)) {
          if (t.held || (c.only && !c.only.includes(t.type))) continue;
          const body = bodyNow(t);
          if (c.statuses.length && c.statuses.every((x) => (body.ciW?.[x] ?? 0) >= 0.99 || body.ci?.includes?.(x))) continue;
          const f = c.save ? failChance(c.save.ability, c.save.dc, body, c.spell) : 1;
          // Сведённых в одного существ (толпа больше потолка) поштучное заклинание выключает лишь долю: в среднем столько же
          const share = Number.isFinite(c.count) ? Math.min(1, 1 / t.mult) : 1;
          const p = f * share * (c.toHit !== null && c.toHit !== undefined ? hitChance(c.toHit, body.ac) : 1) * (t.legRes > 0 ? 0.3 : 1);
          if (!(p > 0.02)) continue;
          const span = Math.min(c.rounds, R);
          const k = c.wake ? span * 0.6 : c.repeat && f < 1 ? (1 - f ** span) / (1 - f) : span;
          list.push({ t, f, share, v: p * Math.min(1, k / R) * t.hp });
        }
        if (!list.length) continue;
        list.sort((a, b) => b.v - a.v);
        const chosen = list.slice(0, Math.max(1, Number.isFinite(c.count) ? c.count : list.length));
        out.push({ item: { id: c.item ?? c.id, name: c.name }, strikes: [], pool, expected: 0, control: c, victims: chosen, value: chosen.reduce((n, x) => n + x.v, 0) });
      }
      return out;
    };
    const hold = (u, o) => {
      const c = o.control;
      let rec = null;
      if (c.conc) {
        drop(u, (a) => a.conc);
        rec = { opt: o, conc: true, mode: "control", left: c.rounds - 1, victims: [] };
        u.active.push(rec);
      }
      for (const { t, f, share } of o.victims) {
        if (!stands(t) || t.held) continue;
        if (c.toHit !== null && c.toHit !== undefined && rnd() >= hitChance(c.toHit, bodyNow(t).ac)) continue;
        if (rnd() >= f * share) continue;
        // Легендарная устойчивость: провал превращается в успех
        if (t.legRes > 0) { t.legRes--; continue; }
        t.held = { ctl: c, by: u, rec, left: c.rounds, f };
        rec?.victims.push(t);
        // Выведенный из строя теряет концентрацию
        drop(t, (a) => a.conc);
      }
      return false;
    };
    const call = (u, o, a) => {
      a.spawned = units.filter((x) => x.owner === u && x.summonKey === o.summon.key);
      for (const x of a.spawned) {
        x.hp = x.hp0;
        x.fell = false;
        x.target = null;
        x.active = [];
      }
    };
    const act = (u, o, t, lane) => {
      spend(u, o.pool);
      // Что тратит запас или держится — в сводку: кто что применил и сколько раз за бой
      if ((o.pool || o.persist || o.control) && o.item) {
        const k = `${u.side}|${u.key}|${o.item.name}`;
        if (!acc.used.has(k)) acc.used.set(k, { side: u.side, key: u.key, by: u.name, name: o.item.name, n: 0 });
        acc.used.get(k).n++;
      }
      if (o.control) return hold(u, o);
      if (!o.persist) return resolve(u, o, t);
      if (o.persist.conc) drop(u, (a) => a.conc);
      const a = { opt: o, conc: o.persist.conc, mode: o.persist.mode, left: o.persist.rounds - 1, fresh: lane === "main" };
      u.active.push(a);
      if (a.mode === "summon") { call(u, o, a); return false; }
      if (o.strikes.length) return resolve(u, o, t);
      if (a.mode === "auto") autoHit(u, a);
      return false;
    };
    const healSide = (side, budget) => {
      let rest = budget;
      // Сперва поднимают упавших персонажей, потом лечат самых побитых
      const list = units.filter((u) => u.side === side && (up(u) || u.pc) && u.hp < u.cap)
        .sort((a, b) => (up(a) - up(b)) || (a.hp / a.cap - b.hp / b.cap));
      for (const u of list) {
        if (rest <= 0) break;
        const add = Math.min(rest, u.cap - u.hp);
        u.hp += add;
        rest -= add;
      }
      return budget - rest;
    };
    const healLeft = { ...heal0 };

    let round = 0, done = over();
    while (!done && round < MAX_ROUNDS) {
      round++;
      for (const u of order) {
        if (!up(u) || !u.enemy) continue;
        for (const [key, pool] of u.recharge) {
          if (left(u, pool) < pool.n && rnd() < pool.recharge) u.pools.set(key, left(u, pool) + 1);
        }
        // Длящиеся: срок выходит, а то, что бьёт само, бьёт и без хода заклинателя.
        // Призванных всех убили или выключенные очнулись — заклинание держать незачем
        drop(u, (a) => !(a.left-- > 0) || (a.mode === "summon" && !a.spawned.some(up)) || (a.mode === "control" && !a.victims.some((x) => x.held?.rec === a)));
        for (const a of u.active) {
          a.fresh = false;
          if (a.mode === "auto") autoHit(u, a);
        }
        if (over()) { done = true; break; }
        // Выключенный пропускает ход; в конце хода — повторный спасбросок, срок идёт
        if (u.held) {
          const h = u.held;
          h.left--;
          if (h.left <= 0 || (h.ctl.repeat && rnd() >= h.f)) u.held = null;
          continue;
        }
        let t = pick(u);
        if (!t) continue;
        const m = menu(u, t);
        // Выведен из строя или занят содействием — ход без ударов
        if (rnd() >= m.scale) continue;
        let hit = false;
        // Бонусное сотворение длящегося или выключение бонусным — до действия: «Огненный клинок» бьёт этим же ходом
        let bonus = choose(u, [...m.bonus, ...repeats(u, "bonus", t), ...controls(u, "bonus")], t, m);
        if (bonus?.persist || bonus?.control) hit = act(u, bonus, t, "bonus") || hit;
        else bonus = null;
        t = pick(u);
        const main = t ? choose(u, [...menu(u, t).main, ...repeats(u, "action", t), ...controls(u, "action")], t, menu(u, t)) : null;
        if (main) hit = act(u, main, t, "main") || hit;
        if (m.single && m.extra > 0 && rnd() < m.extra) {
          t = pick(u);
          if (t) hit = resolve(u, { strikes: [m.single], expected: m.single.expected }, t) || hit;
        }
        if (!bonus) {
          t = pick(u);
          const mb = t ? menu(u, t) : null;
          bonus = t ? choose(u, [...mb.bonus, ...repeats(u, "bonus", t)], t, mb) : null;
          if (bonus) hit = act(u, bonus, t, "bonus") || hit;
        }
        // Довесок раз в ход (скрытая атака) — по тому, кого достали
        if (hit && m.once > 0) {
          const c = pick(u);
          if (c) hurt(c, m.once * u.mult, m.once);
        }
        for (const s of m.leg) {
          const c = pick(u);
          if (c) strike(u, s, c);
        }
        if (over()) { done = true; break; }
      }
      if (!done) {
        for (const side of ["A", "B"]) {
          if (healLeft[side] > 0) healLeft[side] -= healSide(side, Math.min(healLeft[side], perRound[side]));
        }
      }
    }

    const aUp = units.some((u) => u.side === "A" && present(u));
    const foesUp = units.some((t) => t.side === "B" && present(t));
    if (!aUp) acc.lose++;
    else if (!foesUp) acc.win++;
    else acc.stall++;
    acc.rounds += round;
    const start = pcs.reduce((n, u) => n + u.hp0, 0);
    const end = aUp ? pcs.reduce((n, u) => n + u.hp, 0) : 0;
    acc.lost += start > 0 ? Math.max(0, Math.min(1, 1 - end / start)) : 1;
    const fell = pcs.filter((u) => u.fell);
    if (fell.length) acc.down++;
    acc.downs += fell.length;
    for (const u of fell) acc.fell.set(u, acc.fell.get(u) + 1);
    if (slotTotal) acc.slots += pcs.reduce((n, u) => n + u.spentSlots, 0) / slotTotal;
  }

  // Персонаж может быть разыгран один раз — сводим по ключу
  const fell = new Map();
  for (const [u, n] of acc.fell) fell.set(u.key, { key: u.key, name: u.name, p: n / runs });
  return {
    runs, win: acc.win / runs, lose: acc.lose / runs, stall: acc.stall / runs, rounds: acc.rounds / runs,
    lost: acc.lost / runs, down: acc.down / runs, downs: acc.downs / runs, slots: slotTotal ? acc.slots / runs : null,
    fell: [...fell.values()].sort((a, b) => b.p - a.p),
    used: [...acc.used.values()].map((x) => ({ ...x, n: x.n / runs })).sort((a, b) => b.n - a.n)
  };
}

/**
 * Где проходят границы ступеней: сколько хитов отряд теряет, какой шанс, что кто-то упадёт, и какой — что отряд проиграет.
 * Значение ниже первой границы — первая ступень, выше последней — последняя. Ступень боя — худшая из трёх.
 * По словам DMG 2024: низкая — без потерь, средняя — слабые могут выбыть, высокая — бой может стоить жизни.
 * В DMG 2014 те же слова на ступень ниже: средняя 2014 — это низкая 2024, сложная — средняя, смертельная — высокая и выше;
 * низкая 2024 делится на тривиальную, лёгкую и среднюю.
 */
export const BANDS = {
  2024: { lost: [0.2, 0.45, 0.7], down: [0.15, 0.5, 0.85], lose: [0.01, 0.05, 0.2] },
  2014: { lost: [0.05, 0.1, 0.2, 0.45], down: [0.01, 0.05, 0.15, 0.5], lose: [0.002, 0.005, 0.01, 0.05] }
};

/** Положение на шкале: целая часть — номер ступени, дробная — где внутри неё */
export function place(v, bounds) {
  if (!(v > 0)) return 0;
  for (let i = 0; i < bounds.length; i++) {
    const lo = i ? bounds[i - 1] : 0;
    if (v < bounds[i]) return i + (v - lo) / (bounds[i] - lo);
  }
  const last = bounds.at(-1), prev = bounds.at(-2) ?? 0;
  return Math.min(bounds.length + 1, bounds.length + (v - last) / Math.max(1e-9, last - prev));
}

/**
 * Сложность по исходу боя.
 * @returns {{danger:number, label:string, by:"lost"|"down"|"lose", parts:object}|null}
 */
export function battleRating(stats, rules = "2024") {
  if (!stats) return null;
  const key = rules === "2014" ? 2014 : 2024;
  const b = BANDS[key], labels = LABELS[key];
  // Кто-то упал, а отряд цел и победил — это высокая 2024 (смертельная 2014), но не выше: туда ведут только потери и поражение
  const parts = { lost: place(stats.lost, b.lost), down: Math.min(place(stats.down, b.down), key === 2024 ? 2.99 : 4.99), lose: place(stats.lose, b.lose) };
  let by = "lost";
  for (const k of ["down", "lose"]) if (parts[k] > parts[by]) by = k;
  const danger = parts[by];
  return { danger, label: labels[Math.min(labels.length - 1, Math.floor(danger))], by, parts };
}

/** Какую часть шкалы заказывают в подборе: [min, max) и середина, куда целим */
export function targetBand(target, rules = "2024") {
  const key = rules === "2014" ? 2014 : 2024;
  const i = LABELS[key].indexOf(target);
  if (i < 0) return { min: 0, max: Infinity, aim: 1 };
  const last = i === LABELS[key].length - 1;
  return { min: i, max: last ? i + 0.8 : i + 1, aim: i === 0 ? 0.6 : i + (last ? 0.3 : 0.5) };
}
