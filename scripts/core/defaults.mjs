/**
 * Исходные числа оценки. Официальной формулы готовности нет: всё это —
 * отправная точка, ГМ правит её на вкладке «Веса готовности».
 */

/** Вес костей хитов по самой кости: у одинаковой кости одинаковый */
export const DIE_WEIGHTS = { 6: 4, 8: 6, 10: 8, 12: 10 };

/** Кость хитов стандартных классов */
export const CLASS_DIE = { artificer: 8, barbarian: 12, bard: 8, cleric: 8, druid: 8, fighter: 10, monk: 8, paladin: 10, ranger: 10, rogue: 8, sorcerer: 6, warlock: 8, wizard: 6 };

/** Доли готовности по классам: хиты, кости хитов, ячейки, ресурсы (сумма 100) */
export const CLASS_WEIGHTS = {
  artificer: { hp: 54, hd: 6, slots: 30, res: 10 },
  barbarian: { hp: 55, hd: 10, slots: 0, res: 35 },
  bard: { hp: 34, hd: 6, slots: 45, res: 15 },
  cleric: { hp: 34, hd: 6, slots: 45, res: 15 },
  druid: { hp: 34, hd: 6, slots: 45, res: 15 },
  fighter: { hp: 57, hd: 8, slots: 0, res: 35 },
  monk: { hp: 54, hd: 6, slots: 0, res: 40 },
  paladin: { hp: 47, hd: 8, slots: 30, res: 15 },
  ranger: { hp: 52, hd: 8, slots: 30, res: 10 },
  rogue: { hp: 84, hd: 6, slots: 0, res: 10 },
  sorcerer: { hp: 31, hd: 4, slots: 50, res: 15 },
  warlock: { hp: 39, hd: 6, slots: 40, res: 15 },
  wizard: { hp: 31, hd: 4, slots: 60, res: 5 }
};

/** Класса нет в таблице (свой или сторонний) — по тому, как он колдует; вес костей берётся по его кости */
export const PROGRESSION_WEIGHTS = {
  full: { hp: 34, hd: 6, slots: 45, res: 15 },
  half: { hp: 47, hd: 8, slots: 30, res: 15 },
  third: { hp: 57, hd: 8, slots: 15, res: 20 },
  pact: { hp: 39, hd: 6, slots: 40, res: 15 },
  none: { hp: 57, hd: 8, slots: 0, res: 35 }
};

/** Во сколько раз состояние режет готовность прямо сейчас */
export const CONDITION_FACTORS = {
  blinded: 0.7, charmed: 0.8, frightened: 0.8, grappled: 0.95, poisoned: 0.8, prone: 0.95,
  restrained: 0.7, incapacitated: 0, stunned: 0, paralyzed: 0, petrified: 0, unconscious: 0, dead: 0
};

export const DEFAULT_TUNING = {
  classes: CLASS_WEIGHTS,
  progressions: PROGRESSION_WEIGHTS,
  conditions: CONDITION_FACTORS,
  /** Сколько готовности снимает один уровень истощения */
  exhaustionStep: 0.1,
  /** Вес вклада союзника: (доля снятых хитов врагов + доля принятых ударов) × вес */
  allyRelief: 0.5,
  /** Вес содействия: 1 — множитель из расчёта целиком, 0 — на сложность не влияет */
  supportWeight: 0.5,
  /** Вес ресурса не от класса (вид, черта) против классового */
  minorResource: 0.5,
  /** Цена ячейки по кругам 1–9 */
  slotCost: [1, 2, 3, 4, 5, 6, 7, 8, 9]
};

/** Пустое поле правки = исходное значение; правки ГМа лежат поверх */
export function mergeTuning(saved = {}) {
  const s = saved ?? {};
  const classes = structuredClone(CLASS_WEIGHTS);
  for (const [id, w] of Object.entries(s.classes ?? {})) classes[id] = { ...(classes[id] ?? PROGRESSION_WEIGHTS.none), ...w };
  const progressions = structuredClone(PROGRESSION_WEIGHTS);
  for (const [id, w] of Object.entries(s.progressions ?? {})) progressions[id] = { ...progressions[id], ...w };
  return {
    classes, progressions,
    conditions: { ...CONDITION_FACTORS, ...(s.conditions ?? {}) },
    exhaustionStep: s.exhaustionStep ?? DEFAULT_TUNING.exhaustionStep,
    allyRelief: s.allyRelief ?? DEFAULT_TUNING.allyRelief,
    supportWeight: s.supportWeight ?? DEFAULT_TUNING.supportWeight,
    minorResource: s.minorResource ?? DEFAULT_TUNING.minorResource,
    slotCost: s.slotCost ?? [...DEFAULT_TUNING.slotCost]
  };
}
