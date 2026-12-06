/** Что модуль помнит для мира: черновик боя, библиотеки, фильтры, веса. */

export const MODULE_ID = "encounter-mechanics";
import { mergeTuning } from "./core/defaults.mjs";

export const DEFAULT_DRAFT = {
  rules: "2024", party: [], foes: [], name: "", encounter: "",
  target: { 2024: "moderate", 2014: "medium" }, basis: "now", composition: "bossMinions", safeFirst: true, vs: false, allyFrom: "all", support: true,
  // За кого отряд в VS: "ally" — за «Других», "foe" — за «Одних», "none" — ни за кого
  stand: "ally"
};
export const DEFAULT_FILTERS = {
  types: [], sizes: [], habitats: [], anyHabitat: true, rules: [], books: [], crMin: null, crMax: null, prefer: "2024", skipGood: true, blacklist: []
};
export const DEFAULT_LIBRARIES = { toggles: {}, order: [] };

const KEYS = { draft: DEFAULT_DRAFT, filters: DEFAULT_FILTERS, libraries: DEFAULT_LIBRARIES, tuning: {} };

export function registerStore() {
  for (const key of Object.keys(KEYS)) {
    game.settings.register(MODULE_ID, key, { scope: "world", config: false, type: Object, default: {} });
  }
}

export function load(key) {
  const saved = game.settings.get(MODULE_ID, key) ?? {};
  return foundry.utils.deepClone({ ...KEYS[key], ...saved });
}

export const save = (key, value) => game.settings.set(MODULE_ID, key, value);

/** Веса с правками ГМа поверх исходных */
export const tuning = () => mergeTuning(game.settings.get(MODULE_ID, "tuning"));
