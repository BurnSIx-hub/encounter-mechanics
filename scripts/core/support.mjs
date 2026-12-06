/**
 * Содействие: чем стороны боя помогают своим и мешают чужим — баффы, ауры, лечение, помехи, реакции.
 * Чистые функции: на входе снимки существ, на выходе — кто что применил, как изменился урон и что посчитать не удалось.
 *
 * Существо: {key, name, qty, hp, enemy (удары, как у врага), body (КД, спасброски…), support (умения с листа),
 *            traits (черты без данных), slots {круг: число}, abil {cha: мод}, prof, type, has (имена уже действующих эффектов)}
 */

import { enemySustained, failChance, hitChance, anyOf, areaTargets, FIGHT_ROUNDS } from "./damage.mjs";

const KINDS = ["mwak", "rwak", "msak", "rsak"];
const PROB = ["adv", "dis", "grantAdv", "grantDis", "grantAdvMelee", "grantDisRanged", "incap", "critMelee", "extra"];
const SUMS = ["grantAtk", "ac", "save", "hpMax"];
const MAPS_P = ["saveAdv", "saveDis", "saveAuto", "dr", "di", "ci"];
const lower = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е");

/* --------------------------------- Состояния --------------------------------- */

/** Что состояние делает с бросками. Чего нет в таблице — числа не имеет */
export const STATUS = {
  blinded: { dis: 1, grantAdv: 1 },
  frightened: { dis: 1 },
  poisoned: { dis: 1 },
  restrained: { dis: 1, grantAdv: 1, saveDis: { dex: 1 } },
  prone: { dis: 1, grantAdvMelee: 1, grantDisRanged: 1, short: true },
  invisible: { adv: 1, grantDis: 1 },
  dodging: { grantDis: 1, saveAdv: { dex: 1 } },
  incapacitated: { incap: 1 },
  stunned: { incap: 1, grantAdv: 1, saveAuto: { str: 1, dex: 1 } },
  paralyzed: { incap: 1, grantAdv: 1, saveAuto: { str: 1, dex: 1 }, critMelee: 1 },
  unconscious: { incap: 1, grantAdv: 1, saveAuto: { str: 1, dex: 1 }, critMelee: 1 },
  sleeping: { incap: 1, grantAdv: 1, saveAuto: { str: 1, dex: 1 }, critMelee: 1 },
  petrified: { incap: 1, grantAdv: 1, saveAuto: { str: 1, dex: 1 }, dr: { all: 1 } }
};
/** Состояния, которые в бою что-то значат, но в бросках не выражаются */
const STATUS_SOFT = new Set(["charmed", "cursed", "silenced"]);

/* ------------------------------ Чтение эффектов ------------------------------ */

const IGNORE = new RegExp("^(" + [
  "attributes\\.(movement|senses|init|encumbrance|exhaustion|concentration|death|spellcasting|attunement)", "token\\.", "ATL\\.", "macro\\.",
  "flags\\.(dae|dnd5e|cat|core|world|babele|tidy5e|ddb|ag-|midi-qol\\.(optional|onUseMacroName|carefulSpells|sculptSpells))", "skills\\.", "tools\\.",
  "traits\\.(languages|size|weaponProf|armorProf|toolProf)", "traits\\.(dr|di|dv|ci)\\.(bypasses|custom)", "details\\.", "abilities\\.\\w+\\.(check|value|max|proficient)", "bonuses\\.abilities\\.(check|skill)",
  "bonuses\\.spell\\.dc", "name$", "img$", "properties", "damage\\.base\\.(types|custom\\.enabled)", "description", "range\\.", "activation\\.", "uses\\.", "currency\\.",
  "check$", "healing$", "resources\\.", "scale\\.", "method$", "activation$", "preparation", "level$", "target\\.", "duration\\.", "attunement", "attuned$", "equipped$", "identified$", "quantity$", "weight", "price", "rarity$"
].join("|") + ")");

function kindsOf(k) {
  if (!k || k === "all") return KINDS;
  if (k === "weapon") return ["mwak", "rwak"];
  if (k === "spell") return ["msak", "rsak"];
  return KINDS.includes(k) ? [k] : [];
}

const put = (patch, field, key, v) => { (patch[field] ??= {})[key] = (patch[field][key] ?? 0) + v; };
const mark = (patch, field, key, v = 1) => { (patch[field] ??= {})[key] = anyOf(patch[field][key], v); };
const bump = (patch, field, v = 1) => { patch[field] = anyOf(patch[field], v); };
const damagePart = (c) => ({ dice: c.dice ?? 0, flat: c.flat ?? (c.avg ?? 0), types: c.dtype ? [c.dtype] : [] });

/** Одно изменение эффекта → поле заплатки. Ответ: "ok" | "ignore" | "unknown" */
function readChange(c, patch) {
  const key = String(c.key ?? "").replace(/^system\./, "");
  const type = String(c.type ?? "add");
  const raw = String(c.raw ?? "").trim();
  const sign = type === "subtract" ? -1 : 1;
  const v = Number.isFinite(c.avg) ? c.avg * sign : null;
  const truthy = !/^(0|false|)$/i.test(raw);
  let m;

  // Правила dnd5e 6: вид изменения — «бонус» или «преимущество», ключ — вид броска
  if (type === "dnd5e.bonus" || type === "dnd5e.advantage") {
    if (key === "check" || key === "healing") return "ignore";
    if (type === "dnd5e.advantage") {
      const up = (v ?? Number(raw)) >= 0;
      if (key === "attack" || key === "d20") bump(patch, up ? "adv" : "dis");
      if (key === "save" || key === "d20") mark(patch, up ? "saveAdv" : "saveDis", "all");
      return ["attack", "save", "d20"].includes(key) ? "ok" : "unknown";
    }
    if (v === null) return "unknown";
    if (key === "attack" || key === "d20") for (const k of KINDS) put(patch, "atk", k, v);
    if (key === "save" || key === "d20") patch.save = (patch.save ?? 0) + v;
    if (key === "damage") for (const k of KINDS) (patch.dmg ??= {})[k] = [...(patch.dmg[k] ?? []), damagePart(c)];
    return ["attack", "save", "d20", "damage"].includes(key) ? "ok" : "unknown";
  }
  if (type === "dnd5e.minimum" || type === "dnd5e.maximum") return "unknown";

  if ((m = /^bonuses\.(mwak|rwak|msak|rsak|weapon|spell)\.(attack|damage)$/.exec(key))) {
    if (v === null) return "unknown";
    for (const k of kindsOf(m[1])) {
      if (m[2] === "attack") put(patch, "atk", k, v);
      else (patch.dmg ??= {})[k] = [...(patch.dmg[k] ?? []), damagePart(c)];
    }
    return "ok";
  }
  if ((m = /^rolls\.damage\.(mwak|rwak|msak|rsak|all)\.bonus$/.exec(key))) {
    if (v === null) return "unknown";
    for (const k of kindsOf(m[1])) (patch.dmg ??= {})[k] = [...(patch.dmg[k] ?? []), damagePart(c)];
    return "ok";
  }
  if (/^(bonuses\.abilities\.save|rolls\.ability\.save\.bonus)$/.test(key)) {
    if (v === null) return "unknown";
    patch.save = (patch.save ?? 0) + v;
    return "ok";
  }
  if ((m = /^abilities\.(\w+)\.(bonuses\.save|save\.roll\.bonus)$/.exec(key))) {
    if (v === null) return "unknown";
    put(patch, "saves", m[1], v);
    return "ok";
  }
  if ((m = /^abilities\.(\w+)\.save\.roll\.mode$/.exec(key))) {
    mark(patch, (v ?? Number(raw)) >= 0 ? "saveAdv" : "saveDis", m[1]);
    return "ok";
  }
  if (/^rolls\.ability\.save\.mode$/.test(key)) {
    mark(patch, (v ?? Number(raw)) >= 0 ? "saveAdv" : "saveDis", "all");
    return "ok";
  }
  if (key === "attributes.ac.bonus") {
    if (v === null) return "unknown";
    patch.ac = (patch.ac ?? 0) + v;
    return "ok";
  }
  if (key === "attributes.ac.min") {
    if (v === null) return "unknown";
    patch.acMin = Math.max(patch.acMin ?? 0, v);
    return "ok";
  }
  if (/^attributes\.ac\.(calc|calcs)$/.test(key)) {
    if (raw !== "mage") return "unknown";
    patch.acMage = 1;
    return "ok";
  }
  if (/^attributes\.hp\.(tempmax|bonuses\.overall)$/.test(key)) {
    if (v === null) return "unknown";
    patch.hpMax = (patch.hpMax ?? 0) + v;
    return "ok";
  }
  if (key === "attributes.hp.temp") {
    if (v === null) return "unknown";
    patch.temp = Math.max(patch.temp ?? 0, v);
    return "ok";
  }
  if ((m = /^traits\.(dr|di|ci)\.value$/.exec(key))) {
    const id = lower(raw);
    if (!id) return "unknown";
    mark(patch, m[1], id === "all" ? "all" : id);
    return "ok";
  }
  if (key === "traits.dv.value") return "unknown";
  if ((m = /^flags\.midi-qol\.grants\.(advantage|disadvantage)\.attack\.(\w+)$/.exec(key))) {
    if (!truthy) return "ignore";
    const field = m[1] === "advantage" ? "grantAdv" : "grantDis";
    // «Защита от зла и добра»: только против перечисленных видов существ
    const types = raw.match(/[a-z]{4,}/gi)?.filter((t) => !/^(true|false)$/i.test(t)).map(lower) ?? [];
    if (types.length && !/^(1|true)$/i.test(raw)) (patch.byType ??= []).push({ field, types });
    else bump(patch, field);
    return "ok";
  }
  if ((m = /^flags\.midi-qol\.grants\.attack\.bonus\.(\w+)$/.exec(key))) {
    if (v === null) return "unknown";
    patch.grantAtk = (patch.grantAtk ?? 0) + v;
    return "ok";
  }
  if ((m = /^flags\.midi-qol\.(advantage|disadvantage)\.attack\.(\w+)$/.exec(key))) {
    if (!truthy) return "ignore";
    bump(patch, m[1] === "advantage" ? "adv" : "dis");
    return "ok";
  }
  if ((m = /^flags\.midi-qol\.(advantage|disadvantage)\.ability\.save\.(\w+)$/.exec(key))) {
    if (!truthy) return "ignore";
    mark(patch, m[1] === "advantage" ? "saveAdv" : "saveDis", m[2]);
    return "ok";
  }
  if (key === "flags.midi-qol.OverTime") {
    // Спасбросок каждый ход: помеха держится недолго
    if (/saveAbility=/.test(raw)) patch.repeat = true;
    return "ok";
  }
  // Зачарование оружия: ключи считаются от предмета
  if (key === "attack.bonus" || key === "magicalBonus") {
    if (v === null) return "unknown";
    for (const k of ["mwak", "rwak"]) put(patch, "atk", k, v);
    if (key === "magicalBonus") for (const k of ["mwak", "rwak"]) (patch.dmg ??= {})[k] = [...(patch.dmg[k] ?? []), { dice: 0, flat: v, types: [] }];
    return "ok";
  }
  if (key === "damage.parts") {
    if (!c.parts?.length) return "unknown";
    for (const k of ["mwak", "rwak"]) (patch.dmg ??= {})[k] = [...(patch.dmg[k] ?? []), ...c.parts];
    return "ok";
  }
  if (/^damage\.base\.(number|denomination|bonus|custom\.formula)$/.test(key)) return "unknown";
  if (IGNORE.test(key)) return "ignore";
  return "unknown";
}

const USEFUL = ["atk", "dmg", "adv", "dis", "grantAdv", "grantDis", "grantAdvMelee", "grantDisRanged", "grantAtk", "ac", "acMin", "acMage", "save", "saves",
  "saveAdv", "saveDis", "saveAuto", "dr", "di", "ci", "incap", "critMelee", "extra", "temp", "hpMax", "byType"];
const nonZero = (v) => (Array.isArray(v) ? v.length > 0 : v && typeof v === "object" ? Object.values(v).some(nonZero) : !!v);
const useful = (patch) => USEFUL.some((k) => nonZero(patch[k]));

/** Эффект с листа → заплатка, список неразобранного и «мягких» состояний */
export function readEffect(effect) {
  const patch = {};
  const unknown = [], soft = [];
  for (const s of effect.statuses ?? []) {
    const rule = STATUS[s];
    if (rule) mergePatch(patch, rule);
    else if (STATUS_SOFT.has(s)) soft.push(s);
    (patch.statuses ??= []).push(s);
  }
  let read = 0;
  for (const c of effect.changes ?? []) {
    const r = readChange(c, patch);
    if (r === "unknown") unknown.push(String(c.key).replace(/^system\./, ""));
    else if (r === "ok") read++;
  }
  return { name: effect.name ?? "", patch, unknown, soft, useful: useful(patch), empty: !(effect.changes?.length || effect.statuses?.length), read };
}

/** Сложить две заплатки одной силы (эффекты одного умения) */
function mergePatch(into, from) {
  for (const [k, v] of Object.entries(from)) {
    if (k === "short" || k === "repeat" || k === "acMage") into[k] = into[k] || v;
    else if (k === "statuses" || k === "byType") into[k] = [...(into[k] ?? []), ...v];
    else if (k === "acMin" || k === "temp") into[k] = Math.max(into[k] ?? 0, v);
    else if (k === "atk" || k === "saves") for (const [a, n] of Object.entries(v)) put(into, k, a, n);
    else if (k === "dmg") for (const [a, list] of Object.entries(v)) (into.dmg ??= {})[a] = [...(into.dmg[a] ?? []), ...list];
    else if (MAPS_P.includes(k)) for (const [a, n] of Object.entries(v)) mark(into, k, a, n);
    else if (PROB.includes(k)) bump(into, k, v);
    else if (typeof v === "number") into[k] = (into[k] ?? 0) + v;
  }
  return into;
}

const all = (v) => Object.fromEntries(KINDS.map((k) => [k, v]));

/** Знак заплатки: +1 — помощь, −1 — помеха, 0 — и то и другое или ничего */
function valence(p) {
  const sum = (o) => Object.values(o ?? {}).reduce((n, x) => n + x, 0);
  const good = sum(p.atk) > 0 || nonZero(p.dmg) || p.adv || p.extra || p.ac > 0 || p.acMin || p.acMage || p.save > 0 || sum(p.saves) > 0 || nonZero(p.saveAdv)
    || p.grantDis || p.grantAtk < 0 || nonZero(p.dr) || nonZero(p.di) || nonZero(p.ci) || p.temp || p.hpMax > 0 || p.byType?.some((x) => x.field === "grantDis");
  const bad = sum(p.atk) < 0 || p.dis || p.incap || p.ac < 0 || p.save < 0 || sum(p.saves) < 0 || nonZero(p.saveDis) || nonZero(p.saveAuto) || p.grantAdv || p.grantAdvMelee
    || p.critMelee || p.grantAtk > 0 || p.hpMax < 0;
  return good && !bad ? 1 : bad && !good ? -1 : 0;
}

const helpsOffence = (p) => Object.values(p.atk ?? {}).some((x) => x > 0) || nonZero(p.dmg) || p.adv || p.extra;
const hurtsOffence = (p) => Object.values(p.atk ?? {}).some((x) => x < 0) || p.dis || p.incap;

/* ------------------------------ Черты без данных ----------------------------- */

/** Умения, у которых в данных листа нет чисел: узнаём по имени и считаем по правилам */
const TRAIT_RULES = [
  { id: "pack-tactics", re: /pack tactics|тактика стаи/i, make: (u, t, side) => (side.length > 1 ? { timing: "passive", aim: "self", patch: { adv: 1 } } : null) },
  { id: "magic-resistance", re: /magic resistance|(устойчивость|сопротивление) к магии/i, body: (b) => { b.magicRes = true; } },
  { id: "legendary-resistance", re: /legendary resistance|легендарн\S+ (устойчивость|сопротивление)/i, body: (b, t) => { b.legRes = t.uses?.n || t.n || 3; } },
  { id: "aura-of-protection", re: /aura of protection|аура защиты/i, make: (u) => ({ timing: "passive", aim: "others", count: Infinity, patch: { save: Math.max(1, u.abil?.cha ?? 1) } }) },
  { id: "aura-of-courage", re: /aura of courage|аура (отваги|храбрости)/i, make: () => ({ timing: "passive", aim: "allies", count: Infinity, patch: { ci: { frightened: 1 } } }) },
  { id: "leadership", re: /^leadership$|^лидерство$/i, make: () => ({ timing: "action", aim: "others", count: Infinity, rounds: 10, pool: { key: "rule.leadership", n: 1 }, patch: { atk: all(2.5), save: 2.5 } }) },
  { id: "aura-of-authority", re: /aura of authority|аура (власти|авторитета)/i, make: () => ({ timing: "passive", aim: "others", count: Infinity, patch: { adv: 1, saveAdv: { all: 1 } } }) },
  { id: "reckless", re: /^reckless( attack)?$|^безрассудн\S+( атака)?$/i, make: () => ({ timing: "passive", optional: true, aim: "self", patch: { adv: 1, grantAdv: 1 } }) },
  { id: "parry", re: /^parry$|^парирование$/i, make: (u, t) => ({ timing: "reaction", aim: "self", rounds: 1, one: true, patch: { ac: t.n || u.prof || 2 } }) },
  { id: "uncanny-dodge", re: /uncanny dodge|невероятное уклонение/i, make: () => ({ timing: "reaction", aim: "self", rounds: 1, one: true, patch: { dr: { all: 1 } } }) },
  { id: "protection", re: /fighting style: protection|боевой стиль: защита/i, make: () => ({ timing: "reaction", aim: "others", count: 1, rounds: 1, one: true, patch: { grantDis: 1 } }) },
  {
    id: "bardic-inspiration", re: /bardic inspiration|вдохновение барда|бардовское вдохновение/i,
    make: (u, t, side, rounds) => ({ timing: "bonus", aim: "others", count: 1, rounds: Infinity, again: true, pool: t.uses ? { key: "rule.bardic", n: t.uses.n } : null, patch: { atk: all((t.value || 3.5) / (rounds * 1.5)) } })
  }
];

/** Заклинания, у которых на листе эффект пустой: числа из правил */
const SPELL_RULES = [
  { re: /^faerie-fire$|faerie fire|огонь фей|фейское сияние/i, aim: "foes", patch: { grantAdv: 1 } },
  { re: /^bless$|^благословение/i, patch: { atk: all(2.5), save: 2.5 } },
  { re: /^bane$|^порча/i, aim: "foes", patch: { atk: all(-2.5), save: -2.5 } },
  { re: /^shield-of-faith$|shield of faith|щит веры/i, patch: { ac: 2 } },
  { re: /^shield$|^щит$/i, patch: { ac: 5 } },
  { re: /^haste$|^ускорение/i, patch: { ac: 2, extra: 1, saveAdv: { dex: 1 } } },
  { re: /^slow$|^замедление/i, aim: "foes", patch: { ac: -2, saves: { dex: -2 } } },
  { re: /^hex$|^сглаз|^hunters-mark$|hunter.s mark|метка охотника/i, aim: "self", patch: { dmg: all([{ dice: 3.5, flat: 0, types: [] }]) } },
  { re: /^vicious-mockery$|vicious mockery|(язвительная|злая) насмешка/i, aim: "foes", rounds: 1, patch: { dis: 0.67 } },
  { re: /^blur$|^расплывчатость/i, aim: "self", patch: { grantDis: 1 } },
  { re: /^barkskin$|дубовая кожа/i, patch: { acMin: 17 } },
  { re: /^mage-armor$|mage armor|(магический|волшебный) доспех|доспехи мага/i, patch: { acMage: 1 } },
  { re: /^guiding-bolt$|guiding bolt|направляющий (луч|снаряд)/i, aim: "foes", rounds: 1, patch: { grantAdv: 0.5 } }
];

/**
 * Подвох, которого в данных эффекта нет.
 * «Защитные узы»: урон цели делится с наложившим — сопротивление отряду ничего не даёт, остаются +1 к КД и спасброскам.
 * «Сон», «Гипнотический узор» и им подобные спадают от первого же урона или толчка: держатся раунд.
 */
const QUIRKS = [
  { re: /^warding-bond$|warding bond|защитные узы/i, fix: (p) => { delete p.dr; } },
  { re: /^sleep$|^сон$|^hypnotic-pattern$|hypnotic pattern|(гипнотический|завораживающий) узор|^color-spray$|color spray|цветные брызги|^calm-emotions$|^enthrall$/i, rounds: 1 }
];

/** Заклинания «…гуманоида», «…зверя»: на других не действуют, а в данных цели это не записано */
const ONLY = [
  { re: /(hold|charm|dominate)[- ]person|гуманоида/i, types: ["humanoid"] },
  { re: /(dominate|charm)[- ]beast|animal[- ]friendship|(подчинение|приворот) зверя|дружба с животн/i, types: ["beast"] },
  { re: /turn[- ]undead|изгнание нежити/i, types: ["undead"] }
];

/** Спадает при первой же атаке: в бою не держится */
const BREAKS = /^invisibility$|^невидимость$|^sanctuary$|^убежище$/i;

const matchRule = (rules, x) => rules.find((r) => r.re.test(x.ident ?? "") || r.re.test(x.en ?? "") || r.re.test(x.name ?? ""));

/* ------------------------------ Умения существа ------------------------------ */

/** Несколько эффектов у одного умения — варианты на выбор (вид энергии, характеристика) или всё разом? */
function isChoice(effects) {
  if (effects.length < 2) return false;
  return effects.every((e) => /[:(]|\d\s*(\]|$)/.test(e.name));
}

function readUnit(u, ctx, side) {
  // Свои — те, с кем существо заодно: вся сторона или только такие же, если оно само по себе
  const mates = side.filter((t) => t.team === u.team);
  u.abilities = [];
  u.skipped = [];
  const skip = (opt, why, detail = "") => u.skipped.push({ by: u.name, name: opt.name, item: opt.item ?? null, why, detail });
  const done = new Set();
  const push = (opt, extra) => {
    const ab = {
      id: `${opt.id}${extra.tag ?? ""}`, group: opt.id, item: opt.item, name: opt.name, label: extra.label ?? opt.name, spell: opt.kind === "spell",
      timing: opt.timing, conc: !!opt.conc, slot: opt.slot || 0, pool: opt.pool ?? null, rounds: opt.rounds ?? 0, count: 1, again: false, one: false, only: null,
      save: opt.dc ? { ability: opt.ability, dc: opt.dc } : null, toHit: opt.attack ?? null, rider: !!opt.dmg, heal: 0, temp: false, ...extra
    };
    // Часовое без концентрации накладывают до боя; минутное сотворение в бою не успеть
    if (opt.cast === "long" && !(ab.rounds >= 600 && !ab.conc && ab.aim !== "foes")) return;
    ab.pre = ab.aim !== "foes" && !ab.conc && ab.rounds >= 600 && ab.timing !== "passive" && ab.timing !== "reaction" && !ab.rider;
    if (ab.rider && !["action", "bonus", "other"].includes(ab.timing)) return skip(opt, "timing");
    if (ab.rider) ab.timing = "rider";
    else if (ab.timing === "other" || ab.timing === "legendary" || ab.timing === "lair" || ab.timing === "mythic") {
      if (ab.timing !== "other") return skip(opt, "timing");
      // На листе не сказано, когда срабатывает: даром и всегда считаем только то, что идёт каждый ход (регенерация)
      if (opt.when !== "turnStart" && opt.when !== "turnEnd") return skip(opt, "noTiming");
      ab.timing = "passive";
    }
    u.abilities.push(ab);
    done.add(opt.item);
  };

  for (const opt of u.support ?? []) {
    if (opt.act === "summon" || opt.act === "transform") { skip(opt, opt.act); continue; }
    // Зелья и свитки — запас игроков: выпьют или нет, мастер знать не может
    if (opt.kind === "consumable") { skip(opt, "consumable"); continue; }
    if (BREAKS.test(opt.ident ?? "") || BREAKS.test(opt.en ?? "") || BREAKS.test(opt.name ?? "")) { skip(opt, "breaks"); continue; }
    const tt = opt.target?.type ?? "";
    const aura = opt.target?.area?.type === "radius" && (tt === "" || tt === "ally" || tt === "self" || tt === "creature");
    const aimOf = (patch, heal) => {
      const area = !!opt.target?.area;
      if (tt === "ally" || tt === "willing") return "allies";
      if (tt === "enemy") return "foes";
      if (heal) return tt === "self" && !area ? "self" : "allies";
      if (tt === "self" && !area) return "self";
      const v = valence(patch);
      if (v) return v > 0 ? "allies" : "foes";
      return opt.act === "save" || opt.act === "attack" ? "foes" : "allies";
    };
    const countOf = (aim) => {
      const pool = aim === "foes" ? ctx.other(side).length : mates.length;
      if (aim === "self") return 1;
      if (opt.target?.count > 0) return opt.target.count;
      if (opt.target?.area) return areaTargets(opt.target.area, pool, aura && aim !== "foes");
      if (tt === "" || tt === "self") return 1;
      return aim === "foes" ? Math.min(3, pool) : pool;
    };

    if (opt.heal?.avg > 0) {
      const aim = aimOf({}, true);
      // Регенерация лечит каждый ход, а не один раз
      const turns = opt.when === "turnStart" || opt.when === "turnEnd" ? ctx.rounds : 1;
      push(opt, { tag: "#h", aim, count: countOf(aim), heal: opt.heal.avg * turns, temp: !!opt.heal.temp, patch: {}, again: !(opt.rounds >= 600) });
    }
    const effects = (opt.effects ?? []).map(readEffect);
    const good = effects.filter((e) => e.useful);
    if (!good.length) {
      const rule = matchRule(SPELL_RULES, opt) ?? null;
      const trait = rule ? null : matchRule(TRAIT_RULES, opt);
      if (rule) {
        const aim = rule.aim ?? aimOf(rule.patch, false);
        push(opt, { aim, count: countOf(aim), patch: structuredClone(rule.patch), ...(rule.rounds ? { rounds: rule.rounds } : {}) });
      } else if (trait?.make) {
        const made = trait.make(u, { ...opt, uses: opt.pool }, mates, ctx.rounds);
        if (made) push(opt, { ...made, pool: made.pool ?? opt.pool ?? null });
      } else if (opt.heal?.avg > 0) { /* лечение уже взято */ }
      else if (effects.some((e) => e.unknown.length)) skip(opt, "unknown", [...new Set(effects.flatMap((e) => e.unknown))].slice(0, 3).join(", "));
      else if (effects.some((e) => e.soft.length)) skip(opt, "soft", [...new Set(effects.flatMap((e) => e.soft))].join(", "));
      else if (effects.some((e) => e.empty) || (opt.timing === "reaction" && !opt.dmg)) skip(opt, "noData");
      continue;
    }
    const partial = [...new Set(effects.flatMap((e) => e.unknown))];
    if (partial.length) skip(opt, "partly", partial.slice(0, 3).join(", "));
    const sets = isChoice(good) ? good.map((e) => [e]) : [good];
    const quirk = matchRule(QUIRKS, opt);
    const only = matchRule(ONLY, opt)?.types ?? null;
    sets.forEach((set, i) => {
      const patch = set.reduce((p, e) => mergePatch(p, e.patch), {});
      quirk?.fix?.(patch);
      if (!useful(patch)) return;
      // Аура (модуль Aura Effects): действует на своих или на чужих в радиусе, а не на цель умения
      const ring = opt.effects.find((e) => e.aura && set.some((x) => x.name === e.name))?.aura;
      const aim = ring ? (ring.disp < 0 ? "foes" : ring.self ? "allies" : "others") : aimOf(patch, false);
      const count = ring ? (aim === "foes" ? areaTargets({ type: "radius", size: ring.size }, ctx.other(side).length, false) : Infinity) : countOf(aim);
      // Сколько держится сам эффект: у черт длительности часто нет, а у эффекта есть
      const effRounds = Math.max(0, ...opt.effects.filter((e) => set.some((x) => x.name === e.name)).map((e) => Number(e.rounds) || 0));
      push(opt, {
        tag: sets.length > 1 ? `#${i}` : "", label: sets.length > 1 ? set[0].name : opt.name, aim, count, patch, only,
        // Выведенный из строя бросает спасбросок каждый ход, даже если в данных этого нет: так устроены почти все такие умения
        repeat: !!patch.repeat || !!patch.incap, ...(patch.short || quirk?.rounds ? { rounds: Math.min(opt.rounds || 1, quirk?.rounds ?? 1) } : {}),
        // Для боя по ходам: «Сон» и «Узор» спадают от урона, держатся, пока длится заклинание
        wake: !!quirk?.rounds, span: opt.rounds || 0, effRounds
      });
    });
  }

  // Черты без данных: по имени
  for (const t of u.traits ?? []) {
    const rule = matchRule(TRAIT_RULES, t);
    if (!rule) continue;
    rule.body?.(u.body, t);
    if (!rule.make || done.has(t.item)) continue;
    const made = rule.make(u, t, mates, ctx.rounds);
    if (!made) continue;
    u.skipped = u.skipped.filter((s) => s.name !== t.name);
    u.abilities.push({
      id: `${t.item ?? t.name}#rule`, group: `${t.item ?? t.name}#rule`, item: t.item, name: t.name, label: t.name, spell: false, conc: false, slot: 0, pool: null,
      rounds: Infinity, count: 1, again: false, one: false, save: null, toHit: null, rider: false, heal: 0, temp: false, pre: false, ...made
    });
  }
}

/* --------------------------------- Состояние --------------------------------- */

function expand(list, side) {
  const out = [];
  for (const src of list ?? []) {
    if (!(src.qty > 0)) continue;
    const n = Math.min(src.qty, 8);
    for (let i = 0; i < n; i++) {
      out.push({
        // «Сам по себе» — своя команда внутри стороны: свои между собой заодно, с остальными нет.
        // Лагерь (camp) — то же для целой группы: отряд ни за кого, и оба лагеря ему враги, но друг другу не помогают
        ...src, kind: src.key, side, team: src.solo ? `${side}:${src.key}` : src.camp ? `${side}/${src.camp}` : side, i, mult: src.qty / n, body: { ...src.body }, effects: [], spent: 0, heal: 0,
        free: { action: 0, bonus: 0, slot: 0 }, react: 0, conc: null, slotsLeft: { ...(src.slots ?? {}) }, pools: new Map(), has: new Set((src.has ?? []).map(lower)),
        down: !(src.hp > 0), prep: null, first: null
      });
    }
  }
  return out;
}

/** Собрать действующие на существо эффекты: which = "w" — за весь бой, "w1" — к первому удару врага */
function modsOf(u, ctx, which) {
  const m = { atk: all(0), dmg: { mwak: [], rwak: [], msak: [], rsak: [] }, saves: {}, saveAdv: {}, saveDis: {}, saveAuto: {}, dr: {}, di: {}, ci: {}, acMin: [], temp: 0 };
  for (const f of PROB) m[f] = 0;
  for (const f of SUMS) m[f] = 0;
  for (const e of u.effects) {
    const w = e[which];
    if (!(w > 0)) continue;
    const p = e.patch;
    for (const [k, v] of Object.entries(p.atk ?? {})) m.atk[k] += v * w;
    for (const [k, list] of Object.entries(p.dmg ?? {})) for (const d of list) m.dmg[k].push({ dice: d.dice * w, flat: d.flat * w, types: d.types });
    for (const f of PROB) if (p[f]) m[f] = anyOf(m[f], p[f] * w);
    for (const f of SUMS) if (p[f]) m[f] += p[f] * w;
    for (const [k, v] of Object.entries(p.saves ?? {})) m.saves[k] = (m.saves[k] ?? 0) + v * w;
    for (const f of MAPS_P) for (const [k, v] of Object.entries(p[f] ?? {})) m[f][k] = anyOf(m[f][k], v * w);
    if (p.acMin) m.acMin.push({ v: p.acMin, w });
    if (p.acMage && !u.body.armored) m.acMin.push({ v: 13 + (u.body.dex ?? 0), w });
    if (p.temp) m.temp = Math.max(m.temp, p.temp * w);
    for (const c of p.byType ?? []) {
      const foes = ctx.other(ctx.sideOf(u));
      const share = foes.length ? foes.filter((f) => c.types.includes(lower(f.type))).length / foes.length : 0;
      m[c.field] = anyOf(m[c.field], share * w);
    }
  }
  return m;
}

function prepared(u, ctx, which = "w") {
  const slot = which === "w" ? "prep" : "first";
  if (u[slot]) return u[slot];
  const m = modsOf(u, ctx, which);
  const b = u.body;
  let ac = b.ac + m.ac;
  for (const x of m.acMin) ac += x.w * Math.max(0, x.v - ac);
  const saves = {};
  for (const [k, v] of Object.entries(b.saves ?? {})) saves[k] = v + m.save + (m.saves[k] ?? 0);
  const body = {
    ...b, ac, saves, saveAdv: m.saveAdv, saveDis: m.saveDis, saveAuto: m.saveAuto, drW: m.dr, diW: m.di, ciW: m.ci,
    grantAdv: m.grantAdv, grantDis: m.grantDis, grantAdvMelee: m.grantAdvMelee, grantDisRanged: m.grantDisRanged, grantAtk: m.grantAtk, critMelee: m.critMelee,
    hp: (u.hp ?? b.hp ?? 0) + m.temp + m.hpMax
  };
  let enemy = null;
  if (u.enemy && !u.down) {
    const busy = which === "w" ? Math.min(1, u.spent / ctx.rounds) : 0;
    const tune = (a) => {
      if (a.kind !== "attack") return a;
      const k = a.at ?? (a.melee === false ? (a.spell ? "rsak" : "rwak") : (a.spell ? "msak" : "mwak"));
      return { ...a, toHit: a.toHit + m.atk[k], adv: anyOf(a.adv, m.adv), dis: anyOf(a.dis, m.dis), damage: m.dmg[k].length ? [...a.damage, ...m.dmg[k]] : a.damage };
    };
    const again = (p) => ({ ...p, again: p.again.map((g) => ({ ...g, acts: g.acts.map(tune) })) });
    // Концентрацию заняло содействие на другом заклинании: длящееся на ней в расчёте урона не участвует
    const idle = (i) => !!(i.persist?.conc && u.concItem && u.concItem !== i.id);
    enemy = { ...u.enemy, items: u.enemy.items.map((i) => ({ ...i, acts: i.acts.map(tune), ...(i.persist ? { persist: again(i.persist), idle: idle(i) } : {}) })), scale: (u.enemy.scale ?? 1) * (1 - m.incap) * (1 - busy), extra: anyOf(u.enemy.extra, m.extra) };
  }
  const sig = `${u.kind}|${which}|${u.spent}|${u.concItem ?? ""}|${JSON.stringify(m)}`;
  let id = ctx.ids.get(sig);
  if (id === undefined) ctx.ids.set(sig, (id = ctx.ids.size + 1));
  return (u[slot] = { enemy, body, mods: m, id });
}

const touch = (u) => { u.prep = null; u.first = null; };

function pair(ctx, a, t) {
  const A = prepared(a, ctx), T = prepared(t, ctx);
  if (!A.enemy) return 0;
  const key = A.id * 1000003 + T.id;
  let v = ctx.memo.get(key);
  if (v === undefined) ctx.memo.set(key, (v = enemySustained(A.enemy, T.body, ctx.rounds)));
  return v;
}

/** Урон стороны по другой: каждый бьёт всех поровну */
/** То же, но площадь и несколько целей — суммой по всем, кого накроет: для урона стороны целиком */
function pairWide(ctx, a, t, pool) {
  if (!(pool > 1)) return pair(ctx, a, t);
  const A = prepared(a, ctx), T = prepared(t, ctx);
  if (!A.enemy) return 0;
  const key = `${A.id}|${T.id}|${pool}`;
  let v = ctx.memoWide.get(key);
  if (v === undefined) ctx.memoWide.set(key, (v = enemySustained(A.enemy, T.body, ctx.rounds, { pool })));
  return v;
}

function dealt(ctx, S, O) {
  const heads = O.reduce((n, o) => n + o.mult, 0);
  if (!heads) return 0;
  const pool = Math.round(O.reduce((n, o) => n + (o.down ? 0 : o.mult), 0));
  let total = 0;
  for (const s of S) {
    if (s.down || !s.enemy) continue;
    let d = 0;
    for (const o of O) d += o.mult * pairWide(ctx, s, o, pool);
    total += s.mult * d / heads;
  }
  return total;
}

/** Урон, который ждёт одного, если все враги бьют его: чтобы выбрать, кого прикрыть */
function incoming(ctx, t, O) {
  let d = 0;
  for (const o of O) if (!o.down && o.enemy) d += o.mult * pair(ctx, o, t);
  return d;
}

/** Его доля ударов за бой: враги бьют всех поровну. Больше этого лечить незачем */
function wounds(ctx, t, S, O) {
  const heads = S.reduce((n, u) => n + (u.down ? 0 : u.mult), 0);
  return heads ? incoming(ctx, t, O) / heads : 0;
}

const pool = (S) => S.reduce((n, u) => n + u.mult * Math.max(0, u.hp ?? 0), 0);
function extraHp(ctx, S) {
  let n = 0;
  for (const u of S) {
    const m = prepared(u, ctx).mods;
    n += u.mult * (u.heal + m.temp + m.hpMax);
  }
  return n;
}

function measure(ctx) {
  const { A, B } = ctx;
  const dAB = dealt(ctx, A, B), dBA = dealt(ctx, B, A);
  const hpA = pool(A), hpB = pool(B);
  return { dAB, dBA, hpA, hpB, effA: hpA + Math.min(extraHp(ctx, A), dBA), effB: hpB + Math.min(extraHp(ctx, B), dAB) };
}

/** Чья берёт: доля снятых хитов чужих минус доля потерянных своих */
function score(ctx, side) {
  const m = measure(ctx);
  const a = m.dAB / Math.max(1, m.effB) - m.dBA / Math.max(1, m.effA);
  return side === ctx.A ? a : -a;
}

/* ---------------------------------- Выбор ----------------------------------- */

function slotFor(u, level) {
  if (!level) return null;
  const keys = Object.keys(u.slotsLeft).map(Number).filter((l) => l >= level && u.slotsLeft[l] > 0).sort((a, b) => a - b);
  return keys.length ? keys[0] : undefined;
}
const slotsFrom = (u, level) => Object.entries(u.slotsLeft).reduce((n, [l, c]) => n + (Number(l) >= level ? c : 0), 0);
const poolLeft = (u, ab) => (ab.pool ? (u.pools.get(ab.pool.key) ?? ab.pool.n) : Infinity);

/** Когда и надолго ли: раунд, доля боя w и доля к первому удару w1 */
function schedule(ctx, u, ab) {
  const R = ctx.rounds;
  if (u.down || poolLeft(u, ab) <= 0) return null;
  if (ab.slot && slotFor(u, ab.slot) === undefined) return null;
  if (ab.conc && u.conc) return null;
  if (ab.timing === "passive") return { r: 0, w: 1, w1: 1, n: 1 };
  if (ab.pre) return { r: 0, w: 1, w1: 1, n: 1 };
  if (ab.timing === "reaction") {
    const n = Math.min(R - u.react, poolLeft(u, ab), ab.slot ? slotsFrom(u, ab.slot) : Infinity);
    if (n <= 0) return null;
    // «Против одного удара»: прикрывает долю ударов по себе
    const share = ab.one ? Math.min(1, ctx.sideOf(u).length / Math.max(1, 1.5 * ctx.other(ctx.sideOf(u)).length)) : 1;
    return { r: 0, w: n / R * share, w1: share, n };
  }
  if (ab.timing === "rider") {
    // Довесок к обычному удару: накладывается, пока бьёт
    const use = ctx.mainItems(u).has(ab.item) ? 1 : 0.5;
    const span = ab.rounds >= R ? (R + 1) / 2 : Math.min(1, ab.rounds || 1) * (R - 0.5);
    // У заклинания с ячейкой или запасом ударов столько, сколько их осталось
    const n = Math.min(R, poolLeft(u, ab), ab.slot ? slotsFrom(u, ab.slot) : Infinity);
    if (n <= 0) return null;
    return { r: 0, w: Math.min(1, use * span / R) * n / R, w1: 0, n: ab.slot || ab.pool ? n : 1, rider: true };
  }
  const lane = ab.timing === "bonus" ? "bonus" : "action";
  const r = Math.max(u.free[lane], ab.slot ? u.free.slot : 0) + 1;
  if (r > R) return null;
  const left = R - r + 0.5;
  return { r, w: Math.min(left, ab.rounds > 0 ? ab.rounds : left) / R, w1: 0, n: 1, left };
}

/** Шанс, что помеха ляжет на цель, и сколько продержится */
function landing(ctx, u, ab, t, plan) {
  if (ab.aim !== "foes") return 1;
  if (ab.only && !ab.only.includes(lower(t.type))) return 0;
  const body = prepared(t, ctx).body;
  const hard = ab.patch.incap || ab.patch.statuses?.length;
  if (hard && body.legRes) return 0;
  if (ab.patch.statuses?.length && ab.patch.statuses.every((s) => (body.ciW?.[s] ?? 0) >= 0.99 || body.ci?.includes?.(s))) return 0;
  let p = 1;
  if (ab.toHit !== null && ab.toHit !== undefined) p *= hitChance(ab.toHit, body.ac);
  if (ab.save) {
    const fail = failChance(ab.save.ability, ab.save.dc, body, ab.spell);
    // Спасбросок каждый ход: держится 1 + p + p² … раундов из оставшихся
    const span = Math.min(plan.left ?? 0, ab.rounds > 0 ? ab.rounds : Infinity);
    if (ab.repeat && span > 1 && fail < 1) {
      const n = Math.max(1, Math.round(span));
      p *= fail * (1 - fail ** n) / (1 - fail) / n;
    } else p *= fail;
  }
  return p;
}

function candidates(ctx, S, O, u, ab) {
  // Уже действующий на листе бафф второй раз не кладём; пассивные черты в списке эффектов листа числа не меняют
  const taken = (t) => t.effects.some((e) => e.key === lower(ab.name)) || (ab.timing !== "passive" && t.has.has(lower(ab.name)));
  if (ab.aim === "self") return taken(u) ? [] : [u];
  const base = ab.aim === "foes" ? O : S.filter((t) => t.team === u.team && (ab.aim !== "others" || t !== u));
  return base.filter((t) => !t.down && !taken(t));
}

function pickTargets(ctx, S, O, u, ab, plan) {
  const list = candidates(ctx, S, O, u, ab).map((t) => ({ t, land: landing(ctx, u, ab, t, plan) })).filter((x) => x.land > 0.02);
  if (list.length <= ab.count) return list;
  const p = ab.patch;
  const off = ab.aim === "foes" ? hurtsOffence(p) : helpsOffence(p);
  const others = ab.aim === "foes" ? S : O;
  const rank = (x) => {
    if (ab.heal && !ab.temp) return wounds(ctx, x.t, S, O) - x.t.heal;
    const out = off ? dealt(ctx, [x.t], others) / Math.max(0.001, x.t.mult) : 0;
    const def = !off || valence(p) === 0 ? (ab.aim === "foes" ? x.t.hp ?? 0 : incoming(ctx, x.t, O)) : 0;
    return (out + def) * x.land;
  };
  return list.map((x) => ({ ...x, rank: rank(x) })).sort((a, b) => b.rank - a.rank).slice(0, Math.max(1, ab.count));
}

/** Наложить умение; вернуть функцию отмены */
function apply(ctx, S, u, ab, plan, targets) {
  const undo = [];
  const key = lower(ab.name);
  for (const { t, land } of targets) {
    if (ab.heal) {
      const room = Math.max(0, wounds(ctx, t, S, ctx.other(S)) - t.heal);
      const amount = Math.min(ab.heal, room);
      if (ab.temp) {
        const e = { key, ab, by: u, patch: { temp: ab.heal }, w: plan.w, w1: plan.w1 };
        t.effects.push(e);
        undo.push(() => t.effects.splice(t.effects.indexOf(e), 1));
      } else {
        t.heal += amount;
        undo.push(() => { t.heal -= amount; });
      }
    } else {
      const e = { key, ab, by: u, patch: ab.patch, w: plan.w * land, w1: plan.w1 * land };
      t.effects.push(e);
      undo.push(() => t.effects.splice(t.effects.indexOf(e), 1));
    }
    touch(t);
    undo.push(() => touch(t));
  }
  if (ab.timing === "action" && !ab.pre) {
    u.spent += 1;
    touch(u);
    undo.push(() => { u.spent -= 1; touch(u); });
  }
  return () => { for (const f of undo.reverse()) f(); };
}

function tryAbility(ctx, S, O, u, ab, before) {
  const plan = schedule(ctx, u, ab);
  if (!plan) return null;
  if (ab.pre) plan.pre = true;
  const targets = pickTargets(ctx, S, O, u, ab, plan);
  if (!targets.length) return null;
  // Концентрация на содействии гасит длящееся заклинание на ней: выгода считается с этой потерей
  const was = u.concItem;
  if (ab.conc) { u.concItem = ab.item ?? ab.group; touch(u); }
  const undo = apply(ctx, S, u, ab, plan, targets);
  const gain = score(ctx, S) - before;
  undo();
  if (ab.conc) { u.concItem = was; touch(u); }
  return { gain, plan, targets };
}

function commit(ctx, S, u, ab, found) {
  const { plan, targets } = found;
  const healed = () => targets.reduce((n, x) => n + x.t.heal, 0);
  const was = healed();
  apply(ctx, S, u, ab, plan, targets);
  const restored = ab.heal ? (ab.temp ? ab.heal * targets.length : healed() - was) : 0;
  const n = plan.n ?? 1;
  if (ab.pool) u.pools.set(ab.pool.key, poolLeft(u, ab) - n);
  for (let i = 0; i < (ab.slot ? n : 0); i++) {
    const l = slotFor(u, ab.slot);
    if (l !== undefined && l !== null) u.slotsLeft[l] -= 1;
  }
  if (ab.conc) { u.conc = ab.id; u.concItem = ab.item ?? ab.group; touch(u); }
  if (ab.timing === "reaction") u.react += n;
  else if (plan.r > 0) {
    const lane = ab.timing === "bonus" ? "bonus" : "action";
    u.free[lane] = plan.r;
    if (ab.slot) u.free.slot = plan.r;
  }
  ctx.log.push({
    side: S === ctx.A ? "A" : "B", by: u.name, byKey: u.kind, name: ab.label, to: targets.map((x) => x.t.name), toSelf: ab.aim === "self",
    whole: ab.aim !== "self" && targets.length >= (ab.aim === "foes" ? ctx.other(S) : S.filter((t) => t.team === u.team)).filter((t) => !t.down && (ab.aim !== "others" || t !== u)).length && targets.length > 1,
    how: ab.timing === "passive" ? "passive" : ab.pre ? "pre" : ab.timing === "reaction" ? "reaction" : ab.timing === "rider" ? "rider" : ab.timing,
    conc: ab.conc, foes: ab.aim === "foes", heal: restored, temp: ab.temp, round: plan.r,
    chance: ab.aim === "foes" ? targets.reduce((s, x) => s + x.land, 0) / targets.length : 1, gain: found.gain
  });
}

/** Выключает чужого целиком (сон, удержание, изгнание) и применяется в бою действием или бонусным */
const isControl = (ab) => ab.aim === "foes" && ab.patch?.incap > 0 && (ab.timing === "action" || ab.timing === "bonus") && !ab.pre && !ab.rider && !ab.heal;

/** Умение для боя по ходам: кого, с каким спасброском, на сколько, что будет с целью */
function controlOf(ab) {
  const st = ab.patch.statuses ?? [];
  return {
    id: ab.id, item: ab.item, name: ab.label, timing: ab.timing, slot: ab.slot || 0, pool: ab.pool ?? null, conc: !!ab.conc, spell: !!ab.spell,
    save: ab.save, toHit: ab.toHit ?? null, count: ab.count, only: ab.only ?? null, statuses: st,
    rounds: ab.wake ? (ab.span || 10) : (ab.effRounds || ab.span || ab.rounds || 1), repeat: !!ab.repeat && !ab.wake, wake: !!ab.wake,
    // Изгнанного нет на поле: по нему не бьют
    gone: st.includes("ethereal") || /banish|изгнан/i.test(ab.label ?? ""),
    patch: { grantAdv: ab.patch.grantAdv ?? 0, critMelee: ab.patch.critMelee ?? 0, saveAuto: ab.patch.saveAuto ?? null }
  };
}

/** Жадный выбор с отложенной переоценкой: берём самое выгодное, пока от него есть прок */
function planSide(ctx, S, O) {
  // Пассивное действует всегда, выбирать нечего
  for (const u of S) for (const ab of u.abilities) {
    if (ab.timing !== "passive" || ab.pool || ab.slot || ab.used || ab.optional) continue;
    const plan = schedule(ctx, u, ab);
    const targets = plan ? pickTargets(ctx, S, O, u, ab, plan) : [];
    if (!targets.length) continue;
    commit(ctx, S, u, ab, { plan, targets, gain: 0 });
    ab.used = true;
  }
  const queue = [];
  for (const u of S) for (const ab of u.abilities) if (!ab.used) queue.push({ u, ab, gain: Infinity, at: -1 });
  for (let step = 0; step < 80 && queue.length; step++) {
    const before = score(ctx, S);
    let chosen = null;
    for (let guard = 0; guard < 400; guard++) {
      queue.sort((a, b) => b.gain - a.gain);
      const top = queue[0];
      if (!top || !(top.gain > 1e-4)) break;
      if (top.at === step) { chosen = top; break; }
      top.found = tryAbility(ctx, S, O, top.u, top.ab, before);
      top.gain = top.found ? top.found.gain : -Infinity;
      top.at = step;
    }
    if (!chosen) break;
    commit(ctx, S, chosen.u, chosen.ab, chosen.found);
    // Пассивное и довесок к удару берём один раз; остальное само упрётся в ход, ячейки и концентрацию
    if (chosen.ab.timing === "passive" || chosen.ab.timing === "rider") queue.splice(queue.indexOf(chosen), 1);
  }
}

/* ---------------------------------- Итог ----------------------------------- */

const ratio = (now, base) => (base > 0 ? now / base : 1);

/** Усреднить состояние одного вида существ: часть могла получить бафф, часть нет */
function kindState(ctx, units, which) {
  if (!units.length) return null;
  const list = units.map((u) => prepared(u, ctx, which));
  if (list.every((p) => p.id === list[0].id)) return list[0];
  const n = list.length;
  const mean = (f) => list.reduce((s, p) => s + f(p), 0) / n;
  const meanMap = (f) => {
    const keys = new Set(list.flatMap((p) => Object.keys(f(p) ?? {})));
    return Object.fromEntries([...keys].map((k) => [k, mean((p) => f(p)?.[k] ?? 0)]));
  };
  const b0 = list[0].body;
  const body = {
    ...b0, ac: mean((p) => p.body.ac), hp: mean((p) => p.body.hp), saves: meanMap((p) => p.body.saves),
    saveAdv: meanMap((p) => p.body.saveAdv), saveDis: meanMap((p) => p.body.saveDis), saveAuto: meanMap((p) => p.body.saveAuto),
    drW: meanMap((p) => p.body.drW), diW: meanMap((p) => p.body.diW),
    grantAdv: mean((p) => p.body.grantAdv), grantDis: mean((p) => p.body.grantDis), grantAdvMelee: mean((p) => p.body.grantAdvMelee),
    grantDisRanged: mean((p) => p.body.grantDisRanged), grantAtk: mean((p) => p.body.grantAtk), critMelee: mean((p) => p.body.critMelee)
  };
  const e0 = list[0].enemy;
  let enemy = null;
  if (e0) {
    enemy = {
      ...e0, scale: mean((p) => p.enemy?.scale ?? 1), extra: mean((p) => p.enemy?.extra ?? 0),
      items: e0.items.map((item, i) => ({
        ...item, acts: item.acts.map((a, j) => {
          if (a.kind !== "attack") return a;
          const others = list.map((p) => p.enemy.items[i].acts[j]);
          const extra = others.flatMap((o) => o.damage.slice(units[0].enemy.items[i].acts[j].damage.length).map((d) => ({ ...d, dice: d.dice / n, flat: d.flat / n })));
          return { ...a, toHit: others.reduce((s, o) => s + o.toHit, 0) / n, adv: others.reduce((s, o) => s + (o.adv ?? 0), 0) / n, dis: others.reduce((s, o) => s + (o.dis ?? 0), 0) / n, damage: [...units[0].enemy.items[i].acts[j].damage, ...extra] };
        })
      }))
    };
  }
  return { enemy, body };
}

/**
 * Посчитать содействие обеих сторон.
 * @param {{A: object[], B: object[], rounds?: number, enabled?: boolean, quick?: boolean}} input  A — отряд и те, кто с ним; B — враги.
 *   quick — только то, что действует к первому удару (пассивное, заранее наложенное, реакции): для проверки на ваншот.
 */
export function planSupport(input) {
  // Меньше раунда боя не бывает: доли «сколько раундов из боя» делятся на это число
  const rounds = Math.max(1, Number(input.rounds) || FIGHT_ROUNDS);
  const A = expand(input.A, "A"), B = expand(input.B, "B");
  const main = new Map();
  const ctx = {
    rounds, A, B, memo: new Map(), memoWide: new Map(), ids: new Map(), log: [],
    sideOf: (u) => (u.side === "A" ? A : B), other: (S) => (S === A ? B : A),
    mainItems: (u) => {
      if (!main.has(u.kind)) {
        const ids = new Set((u.enemy?.multi?.routines ?? []).flatMap((r) => r.flatMap((s) => s.items)));
        if (!ids.size) for (const i of u.enemy?.items ?? []) if (i.timing === "action") ids.add(i.id);
        main.set(u.kind, ids);
      }
      return main.get(u.kind);
    }
  };
  for (const u of A) readUnit(u, ctx, A);
  for (const u of B) readUnit(u, ctx, B);
  // Бой по ходам выключает поштучно: такие умения раскладка не размазывает, а отдаёт ему
  if (input.discrete) for (const u of [...A, ...B]) {
    u.controls = u.abilities.filter(isControl);
    u.abilities = u.abilities.filter((ab) => !isControl(ab));
  }
  const base = measure(ctx);
  if (input.enabled !== false) {
    if (input.quick) for (const u of [...A, ...B]) u.abilities = u.abilities.filter((ab) => ab.timing === "passive" || ab.timing === "reaction" || (ab.aim !== "foes" && !ab.conc && ab.rounds >= 600 && ab.timing !== "rider"));
    planSide(ctx, A, B);
    planSide(ctx, B, A);
    if (!input.quick) planSide(ctx, A, B);
  }
  const now = measure(ctx);
  const parts = {
    foeDamage: ratio(now.dBA, base.dBA), foeHp: ratio(now.effB, base.effB),
    partyDamage: ratio(now.dAB, base.dAB), partyHp: ratio(now.effA, base.effA)
  };
  const raw = parts.foeDamage * parts.foeHp / Math.max(0.01, parts.partyDamage * parts.partyHp);
  const kinds = (side) => {
    const map = new Map();
    for (const u of side) map.set(u.kind, [...(map.get(u.kind) ?? []), u]);
    return map;
  };
  const kA = kinds(A), kB = kinds(B);
  const seen = new Set();
  const skipped = [];
  for (const u of [...A, ...B]) for (const s of u.skipped) {
    const k = `${u.side}|${u.kind}|${s.name}|${s.why}`;
    // Длящийся урон и призыв считает розыгрыш боя: в «Не учтено» их нет
    if (seen.has(k) || (s.item && (u.enemy?.items ?? []).some((i) => (i.persist || i.summon) && String(i.id).split("~")[0] === s.item))) continue;
    seen.add(k);
    skipped.push({ ...s, side: u.side });
  }
  // Одно умение одного вида существ — одной строкой: цели вместе, шанс средний
  const log = [];
  for (const e of ctx.log) {
    const same = log.find((x) => x.side === e.side && x.byKey === e.byKey && x.name === e.name && x.how === e.how);
    if (!same) { log.push({ ...e, times: 1 }); continue; }
    same.chance = (same.chance * same.times + e.chance) / (same.times + 1);
    same.times++;
    same.heal += e.heal;
    same.whole = same.whole || e.whole;
    same.to = [...new Set([...same.to, ...e.to])];
  }
  return {
    rounds, base, now, parts, factor: Math.max(0.4, Math.min(2.5, raw)), raw, log, skipped,
    heal: { A: A.reduce((n, u) => n + u.mult * u.heal, 0), B: B.reduce((n, u) => n + u.mult * u.heal, 0) },
    /** Существа вида с содействием: which = "w" — за бой, "w1" — к первому удару */
    state: (side, key, which = "w") => kindState(ctx, (side === "A" ? kA : kB).get(key) ?? [], which),
    /** Что выключает чужих поштучно (только при discrete): для боя по ходам */
    controls: (side, key) => ((side === "A" ? kA : kB).get(key)?.[0]?.controls ?? []).map(controlOf),
    /** Сколько существ вида держат концентрацию на содействии и на чём: бой по ходам второй не наложит */
    concOf: (side, key) => {
      const list = (side === "A" ? kA : kB).get(key) ?? [];
      const busy = list.filter((u) => u.conc);
      return { share: list.length ? busy.length / list.length : 0, items: [...new Set(busy.map((u) => u.concItem).filter(Boolean))] };
    }
  };
}
