/** Сложность боя: бюджет 2024 и пороги 2014. Чистые функции. */

/** Правила 2024: низкая / средняя / высокая на персонажа. В Foundry берётся CONFIG.DND5E.ENCOUNTER_DIFFICULTY */
export const BUDGET_2024 = [
  [0, 0, 0], [50, 75, 100], [100, 150, 200], [150, 225, 400], [250, 375, 500], [500, 750, 1100],
  [600, 1000, 1400], [750, 1300, 1700], [1000, 1700, 2100], [1300, 2000, 2600], [1600, 2300, 3100],
  [1900, 2900, 4100], [2200, 3700, 4700], [2600, 4200, 5400], [2900, 4900, 6200], [3300, 5400, 7800],
  [3800, 6100, 9800], [4500, 7200, 11700], [5000, 8700, 14200], [5500, 10700, 17200], [6400, 13200, 22000]
];

/** Правила 2014: лёгкий / средний / сложный / смертельный на персонажа */
export const THRESHOLDS_2014 = [
  [0, 0, 0, 0], [25, 50, 75, 100], [50, 100, 150, 200], [75, 150, 225, 400], [125, 250, 375, 500],
  [250, 500, 750, 1100], [300, 600, 900, 1400], [350, 750, 1100, 1700], [450, 900, 1400, 2100],
  [550, 1100, 1600, 2400], [600, 1200, 1900, 2800], [800, 1600, 2400, 3600], [1000, 2000, 3000, 4500],
  [1100, 2200, 3400, 5100], [1250, 2500, 3800, 5700], [1400, 2800, 4300, 6400], [1600, 3200, 4800, 7200],
  [2000, 3900, 5900, 8800], [2100, 4200, 6300, 9500], [2400, 4900, 7300, 10900], [2800, 5700, 8500, 12700]
];

export const XP_BY_CR = [
  10, 200, 450, 700, 1100, 1800, 2300, 2900, 3900, 5000, 5900, 7200, 8400, 10000, 11500, 13000, 15000, 18000,
  20000, 22000, 25000, 33000, 41000, 50000, 62000, 75000, 90000, 105000, 120000, 135000, 155000
];

export function xpForCr(cr, table = XP_BY_CR) {
  const n = Number(cr);
  if (cr === null || cr === undefined || cr === "" || !Number.isFinite(n) || n < 0) return 0;
  if (n < 1) return Math.max(Math.round(200 * n), 10);
  return table[Math.floor(n)] ?? table.at(-1);
}

const STEPS_2014 = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5];

/** Множитель 2014 за число врагов с поправкой на размер отряда */
export function multiplier2014(foes, partySize) {
  if (foes <= 0) return 1;
  let i = foes === 1 ? 1 : foes === 2 ? 2 : foes <= 6 ? 3 : foes <= 10 ? 4 : foes <= 14 ? 5 : 6;
  if (partySize > 0 && partySize < 3) i += 1;
  else if (partySize >= 6) i -= 1;
  return STEPS_2014[i];
}

const clampLevel = (l) => Math.max(0, Math.min(20, Math.floor(Number(l) || 0)));

/**
 * Пороги отряда: сумма по персонажам.
 * @param {{level:number, readiness?:number}[]} members readiness 0–1; нет — в полной силе
 */
export function partyThresholds(members, rules = "2024", table = null) {
  const t = table ?? (rules === "2014" ? THRESHOLDS_2014 : BUDGET_2024);
  const size = rules === "2014" ? 4 : 3;
  const sum = new Array(size).fill(0);
  for (const m of members) {
    const row = t[clampLevel(m.level)] ?? [];
    for (let i = 0; i < size; i++) sum[i] += (row[i] ?? 0) * (m.readiness ?? 1);
  }
  return sum.map((v) => Math.round(v));
}

export const LABELS = {
  2024: ["low", "moderate", "high", "extreme"],
  2014: ["trivial", "easy", "medium", "hard", "deadly"]
};

/** Что можно заказать в подборе */
export const TARGETS = { 2024: ["low", "moderate", "high"], 2014: ["easy", "medium", "hard", "deadly"] };

/**
 * @param {{xp:number, qty:number}[]} foes
 * @param {number[]} thresholds из partyThresholds
 * @returns {{xp:number, value:number, mult:number, label:string|null}}
 */
export function rate(foes, thresholds, rules = "2024", partySize = 4, relief = 0, factor = 1) {
  const count = foes.reduce((n, f) => n + f.qty, 0);
  const xp = foes.reduce((n, f) => n + f.qty * f.xp, 0);
  const mult = rules === "2014" ? multiplier2014(count, partySize) : 1;
  // relief — опыт врагов, который оттягивают союзники
  // factor — содействие: во сколько раз баффы и помехи сторон меняют тяжесть боя
  const value = Math.max(0, Math.round((xp * mult - relief) * factor));
  let label = null;
  if (count && partySize) {
    if (!thresholds.some((t) => t > 0)) label = LABELS[rules].at(-1);
    else if (rules === "2014") {
      // Высший порог, который опыт достиг
      let i = 0;
      while (i < thresholds.length && value >= thresholds[i]) i++;
      label = LABELS[2014][i];
    } else {
      // Бюджет: сколько опыта ещё укладывается в ступень (как в dnd5e)
      let i = thresholds.findIndex((t) => value <= t);
      if (i < 0) i = thresholds.length;
      label = LABELS[2024][i];
    }
  }
  return { xp, value, mult, label, count };
}

/** Окно опыта для заказанной сложности: [нижняя граница, верхняя, желаемое] */
export function targetWindow(target, thresholds, rules = "2024") {
  if (rules === "2014") {
    const i = TARGETS[2014].indexOf(target);
    const lo = thresholds[i];
    const hi = i < 3 ? thresholds[i + 1] - 1 : Math.round(thresholds[3] * 1.3);
    return { min: lo, max: hi, aim: Math.round((lo + hi) / 2) };
  }
  const i = TARGETS[2024].indexOf(target);
  const hi = thresholds[i];
  const lo = i ? thresholds[i - 1] + 1 : Math.round(thresholds[0] * 0.6);
  return { min: lo, max: hi, aim: Math.round(lo + (hi - lo) * 0.75) };
}
