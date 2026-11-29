/** Актёры dnd5e → простые объекты для считающего ядра. Умения узнаются по данным, а не по названиям. */

import { averageFormula, parseMultiattack, projectileCount } from "./core/damage.mjs";
import { dedupeKey, splitName, isGood } from "./core/names.mjs";
import { xpForCr } from "./core/difficulty.mjs";

const REST_PERIODS = new Set(["sr", "lr", "day", "dawn", "dusk"]);
const PLACEHOLDER = /mystery-man|^icons\/svg\/|^systems\/dnd5e\/(icons|tokens)\//i;
export const NO_IMAGE = "icons/svg/mystery-man.svg";

/** Subject: полный арт актёра; заглушка вместо арта — тогда картинка токена */
export function subjectImage(img, tokenSrc) {
  if (img && !PLACEHOLDER.test(img)) return img;
  if (tokenSrc && !tokenSrc.includes("*") && !PLACEHOLDER.test(tokenSrc)) return tokenSrc;
  return img || NO_IMAGE;
}

/** Запасная картинка, если файл арта не найдётся */
export const fallbackImage = (tokenSrc) => (tokenSrc && !tokenSrc.includes("*") && !PLACEHOLDER.test(tokenSrc) ? tokenSrc : NO_IMAGE);

/* ------------------------------ Персонаж ------------------------------ */

function progressionOf(cls) {
  const p = cls.spellcasting?.progression ?? "none";
  return p === "artificer" ? "half" : p;
}

function resourcesOf(actor) {
  const out = [];
  const add = (item, uses, name) => {
    const max = Number(uses?.max) || 0;
    if (!max || !(uses.recovery ?? []).some((r) => REST_PERIODS.has(r.period))) return;
    const spent = Number(uses.spent) || 0;
    const type = item.system.type?.value ?? "";
    out.push({ name, max, value: Math.max(0, max - spent), minor: !!type && type !== "class" });
  };
  for (const item of actor.items) {
    if (item.type !== "feat") continue;
    const { name } = splitName(item.name);
    add(item, item.system.uses, name);
    for (const a of item.system.activities ?? []) if (a.uses?.max) add(item, a.uses, a.name && a.name !== item.name ? `${name}: ${a.name}` : name);
  }
  return out;
}

export function snapshotPC(actor) {
  const s = actor.system;
  const hp = s.attributes?.hp ?? {};
  const slots = [];
  for (const [key, slot] of Object.entries(s.spells ?? {})) {
    const level = Number(slot?.level ?? key.replace(/\D/g, "")) || 0;
    if (Number(slot?.max) > 0 && level > 0) slots.push({ key, level, value: Number(slot.value) || 0, max: Number(slot.max), pact: key === "pact" });
  }
  const classes = Object.values(actor.classes ?? {}).map((c) => ({
    identifier: c.system.identifier || c.identifier || "", name: splitName(c.name).name,
    levels: Number(c.system.levels) || 0, progression: progressionOf(c),
    die: Number(String(c.system.hd?.denomination ?? "").replace(/\D/g, "")) || 0
  }));
  const saves = {};
  for (const [id, a] of Object.entries(s.abilities ?? {})) saves[id] = Number(a.save?.value ?? a.save ?? a.mod) || 0;
  const trait = (t) => Array.from(s.traits?.[t]?.value ?? []);
  return {
    uuid: actor.uuid, name: actor.name,
    img: subjectImage(actor.img, actor.prototypeToken?.texture?.src), alt: fallbackImage(actor.prototypeToken?.texture?.src),
    level: Number(s.details?.level) || classes.reduce((n, c) => n + c.levels, 0),
    classes,
    hp: { value: Number(hp.value) || 0, max: Number(hp.effectiveMax ?? hp.max) || 0, temp: Number(hp.temp) || 0 },
    hd: { value: Number(s.attributes?.hd?.value) || 0, max: Number(s.attributes?.hd?.max) || 0 },
    slots, resources: resourcesOf(actor),
    exhaustion: Number(s.attributes?.exhaustion) || 0,
    statuses: Array.from(actor.statuses ?? []),
    ac: Number(s.attributes?.ac?.value) || 10,
    saves, dr: trait("dr"), di: trait("di"), dv: trait("dv")
  };
}

/** Для проверки на ваншот временные хиты — тоже хиты */
export const pcTarget = (pc, full = false) => ({
  uuid: pc.uuid, name: pc.name, hp: full ? pc.hp.max : pc.hp.value + pc.hp.temp, ac: pc.ac, saves: pc.saves, dr: pc.dr, di: pc.di, dv: pc.dv
});

/* -------------------------------- Враг -------------------------------- */

const isMultiattack = (item) => item.system.identifier === "multiattack" || /мультиатак|multi-?attack/i.test(item.name);

function resolveFormula(parts, data) {
  let f = parts.filter((p) => p !== "" && p !== null && p !== undefined).join(" + ");
  for (let i = 0; i < 4 && /@/.test(f); i++) f = Roll.replaceFormulaData(f, data ?? {}, { missing: "x" });
  return averageFormula(f);
}

/** up — на сколько кругов заклинание усилено ячейкой */
function damageOf(activity, up = 0) {
  let config;
  try {
    if (up) {
      const rollData = activity.getRollData({ roll: {} });
      rollData.scaling = { increase: up, value: up + 1, toString: () => String(up + 1) };
      if (rollData.item) rollData.item.level = (Number(rollData.item.level) || 0) + up;
      config = activity.getDamageConfig({ scaling: up }, { rollData });
    } else config = activity.getDamageConfig();
  } catch (err) {
    console.warn("encounter-mechanics | урон не разобран", activity.item?.name, err);
    return { list: [], bad: true };
  }
  const list = [];
  let bad = false;
  for (const r of config.rolls ?? []) {
    const avg = resolveFormula(r.parts ?? [], r.data);
    if (!avg) { bad = true; continue; }
    if (avg.dice + avg.flat <= 0) continue;
    const types = Array.from(r.options?.types ?? (r.options?.type ? [r.options.type] : []));
    list.push({ ...avg, types });
  }
  return { list, bad };
}

function timingOf(type) {
  if (type === "action" || type === "bonus" || type === "legendary" || type === "reaction") return type;
  if (type === "lair" || type === "mythic") return type;
  return "other";
}

function hasCachedSpell(item, activity) {
  const ref = `.Item.${item.id}.Activity.${activity.id}`;
  const uuid = activity.spell?.uuid;
  return !!item.actor?.items.some((i) => i.type === "spell"
    && (i.flags?.dnd5e?.cachedFor === ref || (uuid && i._stats?.compendiumSource === uuid)));
}

/** Заклинания, копии которых на актёре нет: читаются из библиотеки и считаются от его же характеристик */
async function linkedSpells(actor) {
  const out = [];
  let lost = false;
  const seen = new Set();
  for (const item of actor.items) {
    for (const a of item.system?.activities ?? []) {
      const uuid = a.type === "cast" ? a.spell?.uuid : null;
      const sig = `${uuid}|${a.spell?.level ?? ""}`;
      if (!uuid || seen.has(sig) || hasCachedSpell(item, a)) continue;
      seen.add(sig);
      try {
        // С кругом, Сл и бонусом атаки, заданными в самом сотворении
        const data = await a.getCachedSpellData();
        if (!data) { lost = true; continue; }
        delete data._id;
        const temp = new Item.implementation(data, { parent: actor });
        temp.prepareFinalAttributes?.();
        out.push(temp);
      } catch (err) {
        console.warn("encounter-mechanics | заклинание не прочиталось", uuid, err);
        lost = true;
      }
    }
  }
  return { out, lost };
}

/** Сколько раз за бой этим можно ударить: расход самого умения или сотворения, которое дало заклинание */
function poolOf(item, activity) {
  const linked = item.type === "spell" ? item.system.linkedActivity : null;
  const src = linked ?? activity;
  const owner = linked?.item ?? item;
  for (const t of src.consumption?.targets ?? []) {
    if (t.type === "activityUses" && Number(src.uses?.max)) return { key: `${owner.id}.${src.id}`, n: Number(src.uses.max) };
    if (t.type !== "itemUses") continue;
    const from = t.target ? owner.actor?.items.get(t.target) : owner;
    if (Number(from?.system.uses?.max)) return { key: from.id ?? from.uuid, n: Number(from.system.uses.max) };
  }
  return null;
}

/** Какими ячейками заклинание можно сотворить: три старших круга, у каждого свой запас */
function castings(item, actor) {
  const base = [{ up: 0, slot: null }];
  if (item.type !== "spell" || !(item.system.level > 0) || item.system.linkedActivity) return base;
  if (!CONFIG.DND5E.spellcasting?.[item.system.method]?.slots) return base;
  const slots = Object.entries(actor.system.spells ?? {})
    .map(([key, s]) => ({ key, level: Number(s?.level ?? key.replace(/\D/g, "")) || 0, n: Number(s?.max) || 0 }))
    .filter((s) => s.n > 0 && s.level >= item.system.level).sort((a, b) => b.level - a.level).slice(0, 3);
  return slots.length ? slots.map((s) => ({ up: s.level - item.system.level, slot: { key: `slot.${s.key}`, n: s.n } })) : base;
}

function actsOf(item, up = 0, slot = null) {
  const acts = [];
  let bad = false;
  const list = Array.from(item.system.activities ?? []);
  const hasAttack = list.some((a) => a.type === "attack");
  for (const a of list) {
    // Сотворение: само заклинание считается отдельной строкой
    if (a.type === "cast") continue;
    if (!["attack", "save", "damage"].includes(a.type)) continue;
    const { list: damage, bad: b } = damageOf(a, up);
    const count = item.type === "spell" ? projectileCount(item.identifier, item.name, {
      level: (Number(item.system.level) || 0) + (up || item.scalingIncrease || 0), cantrip: item.scalingIncrease ?? 0,
      dice: damage[0]?.dice
    }) : 0;
    // Луч и стрела вынесены в отдельную активность без времени — время берём у самого заклинания
    const type = count && timingOf(a.activation?.type ?? "") === "other" ? (item.system.activation?.type ?? "") : (a.activation?.type ?? "");
    const timing = timingOf(type);
    // Спасбросок или урон рядом с атакой того же оружия — довесок на попадании
    const rider = hasAttack && a.type !== "attack" && (timing === "other" || item.type === "weapon");
    if (b) bad = true;
    if (!damage.length) continue;
    // «Сон» и «Цветные брызги»: бросок без вида урона — не урон
    if (item.type === "spell" && a.type === "damage" && damage.every((d) => !d.types.length)) continue;
    const act = { kind: a.type, damage, timing, rider, cost: Number(a.activation?.value) || 1, pool: slot ?? poolOf(item, a) };
    if (count > 1) act.times = count;
    if (a.type === "attack") {
      let toHit = null;
      try {
        const { parts, data } = a.getAttackData();
        toHit = resolveFormula(parts, data);
      } catch { /* помечаем ниже */ }
      if (!toHit) { bad = true; continue; }
      act.toHit = toHit.flat + toHit.dice;
    }
    if (a.type === "save") {
      act.dc = Number(a.save?.dc?.value) || 0;
      act.ability = Array.from(a.save?.ability ?? [])[0] ?? "dex";
      act.onSave = a.damage?.onSave ?? "half";
      if (!act.dc) { bad = true; continue; }
    }
    acts.push(act);
  }
  return { acts, bad };
}

/** Снимок врага и список того, что посчитать не удалось */
export async function snapshotEnemy(actor) {
  const notes = new Set();
  const items = [];
  const refs = [];
  let multiItem = null;
  const linked = await linkedSpells(actor);
  if (linked.lost) notes.add("spells");
  for (const item of [...actor.items, ...linked.out]) {
    if (isMultiattack(item)) { multiItem ??= item; continue; }
    if (!item.system?.activities) continue;
    const [top, ...lower] = castings(item, actor).map((c) => actsOf(item, c.up, c.slot));
    const { acts } = top;
    if (top.bad) notes.add("formula");
    const attacks = Array.from(item.system.activities).filter((a) => a.type === "attack");
    if (item.type !== "spell") {
      refs.push({
        id: item.id, name: item.name, attack: attacks.length > 0 && acts.some((a) => a.kind === "attack"),
        melee: attacks.some((a) => a.attack?.type?.value !== "ranged"), ranged: attacks.some((a) => a.attack?.type?.value === "ranged")
      });
    }
    // Одно умение может работать и действием, и легендарным: делим по времени
    for (const list of [acts, ...lower.map((l) => l.acts)]) for (const x of splitByTiming(list)) items.push({ id: item.id, name: item.name, ...x });
  }

  // Мультиатака ссылается на предметы; у части атак действие не проставлено
  let multi = null;
  if (multiItem) {
    const parsed = parseMultiattack(multiItem.system.description?.value ?? "", refs);
    if (parsed.ok) {
      multi = { routines: parsed.routines, text: describe(parsed.routines, refs) };
      if (parsed.routines.some((r) => r.some((st) => st.any))) notes.add("anyAttack");
    } else notes.add("multiattack");
  }
  // Для мультиатаки и одиночного удара нужен один предмет на id — с временем «действие», если оно есть
  const byId = new Map();
  for (const i of items) {
    const cur = byId.get(i.id);
    if (!cur || (i.timing === "action" && cur.timing !== "action")) byId.set(i.id, i);
  }
  const ordered = [...items.filter((i) => byId.get(i.id) !== i), ...byId.values()];

  const legendary = Number(actor.system.resources?.legact?.max) || 0;
  if (legendary && !items.some((i) => i.timing === "legendary")) notes.add("legendary");
  if (!items.some((i) => i.timing === "action")) notes.add("noDamage");
  if (linked.out.length || actor.items.some((i) => i.type === "spell")) notes.add("spellList");
  return { uuid: actor.uuid, name: actor.name, items: ordered, multi, legendary, notes: [...notes], body: bodyOf(actor) };
}

/** Цель для чужих ударов: хиты, КД, спасброски, сопротивления */
function bodyOf(actor) {
  const s = actor.system;
  const hp = s.attributes?.hp ?? {};
  const max = Number(hp.effectiveMax ?? hp.max) || 0;
  const saves = {};
  for (const [id, a] of Object.entries(s.abilities ?? {})) saves[id] = Number(a.save?.value ?? a.save ?? a.mod) || 0;
  const trait = (t) => Array.from(s.traits?.[t]?.value ?? []);
  return {
    hp: max, hpNow: Math.max(0, Number(hp.value ?? max) || 0) + (Number(hp.temp) || 0),
    ac: Number(s.attributes?.ac?.value) || 10, saves, dr: trait("dr"), di: trait("di"), dv: trait("dv")
  };
}

function splitByTiming(acts) {
  const byTiming = new Map();
  for (const a of acts) {
    const t = a.rider ? "rider" : a.timing;
    if (!byTiming.has(t)) byTiming.set(t, []);
    byTiming.get(t).push(a);
  }
  const riders = byTiming.get("rider") ?? [];
  byTiming.delete("rider");
  return [...byTiming].map(([timing, list]) => ({
    timing, cost: Math.min(...list.map((a) => a.cost)), acts: [...list, ...riders],
    pool: list.every((a) => a.pool) ? list[0].pool : null
  }));
}

function describe(routines, refs) {
  const name = (id) => splitName(refs.find((r) => r.id === id)?.name ?? "?").name;
  return routines.map((r) => r.map((s) => `${s.count} × ${s.any ? "…" : s.items.map(name).join(" / ")}`).join(" + ")).join(" | ");
}

/** Запись библиотеки из документа (перетащили или уже в столкновении) */
export function entryFromActor(actor) {
  const s = actor.system;
  const { name, en } = splitName(actor.name);
  const cr = s.details?.cr ?? null;
  return {
    uuid: actor.uuid, key: dedupeKey(actor.name), name, en,
    img: subjectImage(actor.img, actor.prototypeToken?.texture?.src), alt: fallbackImage(actor.prototypeToken?.texture?.src),
    cr, xp: cr === null ? 0 : xpForCr(cr, CONFIG.DND5E.CR_EXP_LEVELS), type: s.details?.type?.value ?? "", size: s.traits?.size ?? "",
    alignment: s.details?.alignment ?? "", good: isGood(s.details?.alignment)
  };
}
