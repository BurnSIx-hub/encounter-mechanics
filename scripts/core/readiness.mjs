/** Готовность персонажа 0–1 и объяснение, из чего она сложилась. */

import { DIE_WEIGHTS, PROGRESSION_WEIGHTS } from "./defaults.mjs";

const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function classWeights(cls, tuning) {
  const own = tuning.classes[cls.identifier];
  const prog = tuning.progressions[cls.progression] ?? tuning.progressions.none;
  if (!own) {
    // Чужой класс: вес костей хитов по его кости, разница уходит в хиты. Строку, которую правил ГМ, не трогаем
    const base = PROGRESSION_WEIGHTS[cls.progression] ?? PROGRESSION_WEIGHTS.none;
    const hd = DIE_WEIGHTS[cls.die];
    if (!hd || prog.hd !== base.hd || prog.hp !== base.hp) return { ...prog };
    return { ...prog, hd, hp: prog.hp + prog.hd - hd };
  }
  // Воин или плут с колдующим подклассом: ячейки есть, а доля класса — ноль
  if (!own.slots && cls.progression === "third") return { ...own, slots: tuning.progressions.third.slots };
  return { ...own };
}

/** Доли мультикласса — по долям уровней */
export function blendWeights(classes, tuning) {
  const out = { hp: 0, hd: 0, slots: 0, res: 0 };
  const total = classes.reduce((n, c) => n + (c.levels || 0), 0);
  if (!total) return { ...tuning.progressions.none };
  for (const c of classes) {
    const w = classWeights(c, tuning);
    for (const k of Object.keys(out)) out[k] += (Number(w[k]) || 0) * c.levels / total;
  }
  return out;
}

/**
 * @param {object} pc
 *   hp {value,max,temp}; hd {value,max}; classes [{identifier,levels,progression,die}];
 *   slots [{level,value,max}] (магия договора — обычной строкой);
 *   resources [{name,value,max,minor}]; exhaustion; statuses [id]
 */
export function readiness(pc, tuning) {
  const w = blendWeights(pc.classes ?? [], tuning);
  const parts = [];
  const add = (key, weight, frac, detail) => {
    if (weight > 0) parts.push({ key, weight, frac: clamp01(frac), detail });
  };

  const hpMax = Number(pc.hp?.max) || 0;
  const hpNow = Math.max(0, Number(pc.hp?.value) || 0);
  const temp = Math.max(0, Number(pc.hp?.temp) || 0);
  if (hpMax) add("hp", w.hp, (hpNow + temp) / hpMax, { value: hpNow, temp, max: hpMax });
  if (pc.hd?.max) add("hd", w.hd, pc.hd.value / pc.hd.max, { value: pc.hd.value, max: pc.hd.max });

  const slots = (pc.slots ?? []).filter((s) => s.max > 0);
  if (slots.length) {
    const cost = (s) => Number(tuning.slotCost[s.level - 1]) || s.level;
    const max = slots.reduce((n, s) => n + cost(s) * s.max, 0);
    const now = slots.reduce((n, s) => n + cost(s) * Math.min(s.value, s.max), 0);
    add("slots", w.slots, max ? now / max : 1, { list: slots });
  }

  const res = (pc.resources ?? []).filter((r) => r.max > 0);
  if (res.length) {
    const rw = (r) => (r.minor ? tuning.minorResource : 1);
    const total = res.reduce((n, r) => n + rw(r), 0);
    const now = res.reduce((n, r) => n + rw(r) * clamp01(r.value / r.max), 0);
    add("res", w.res, total ? now / total : 1, { list: res });
  }

  // Чего у персонажа нет, из расчёта выпадает, доли остальных растягиваются до 100
  const sum = parts.reduce((n, p) => n + p.weight, 0);
  let value = 0;
  for (const p of parts) {
    p.share = sum ? p.weight / sum * 100 : 0;
    p.points = p.share * p.frac;
    value += p.points / 100;
  }
  if (!sum) value = 1;

  const factors = [];
  const ex = Math.max(0, Number(pc.exhaustion) || 0);
  if (ex) {
    const f = ex >= 6 ? 0 : clamp01(1 - ex * tuning.exhaustionStep);
    factors.push({ key: "exhaustion", level: ex, factor: f });
    value *= f;
  }
  for (const s of new Set(pc.statuses ?? [])) {
    const f = tuning.conditions[s];
    if (f === undefined || f === 1) continue;
    factors.push({ key: "condition", id: s, factor: Number(f) });
    value *= Number(f);
  }
  if (hpMax && hpNow <= 0) {
    factors.push({ key: "down", factor: 0 });
    value = 0;
  }
  return { value: clamp01(value), parts, factors };
}

/** Готовность отряда: взвешена по бюджету опыта, чтобы старшие значили больше */
export function partyReadiness(members, budgetOf) {
  const total = members.reduce((n, m) => n + budgetOf(m.level), 0);
  if (!total) return 1;
  return members.reduce((n, m) => n + budgetOf(m.level) * m.readiness, 0) / total;
}
