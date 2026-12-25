/** Актёры dnd5e → простые объекты для считающего ядра. Умения узнаются по данным, а не по названиям. */

import { averageFormula, parseMultiattack, projectileCount, enemyRound } from "./core/damage.mjs";
import { dedupeKey, splitName, isGood } from "./core/names.mjs";
import { xpForCr } from "./core/difficulty.mjs";
import { creatureLimit, onlyOnTwenty } from "./core/riders.mjs";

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
    saves, dr: trait("dr"), di: trait("di"), dv: trait("dv"), ...frameOf(actor)
  };
}

/** Вид существа; у персонажа без вида — гуманоид */
const creatureOf = (actor) => actor.system.details?.type?.value || (actor.type === "character" ? "humanoid" : "");

/** Мелочи тела: вид существа, для расчёта содействия — иммунитеты к состояниям, ловкость, надет ли доспех */
function frameOf(actor) {
  const s = actor.system;
  return { creature: creatureOf(actor), ci: Array.from(s.traits?.ci?.value ?? []), dex: Number(s.abilities?.dex?.mod) || 0, armored: !!s.attributes?.ac?.equippedArmor };
}

/** Для проверки на ваншот временные хиты — тоже хиты */
export const pcTarget = (pc, full = false) => ({
  uuid: pc.uuid, name: pc.name, hp: full ? pc.hp.max : pc.hp.value + pc.hp.temp, ac: pc.ac, saves: pc.saves, dr: pc.dr, di: pc.di, dv: pc.dv,
  creature: pc.creature ?? "", ci: pc.ci ?? [], dex: pc.dex ?? 0, armored: !!pc.armored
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

/** Перезарядка «5–6»: шанс вернуть применение в начале хода */
function rechargeOf(uses) {
  const r = Array.from(uses?.recovery ?? []).find((x) => x?.period === "recharge");
  if (!r) return 0;
  const v = Number(r.formula) || 6;
  return Math.max(0, Math.min(1, (7 - v) / 6));
}

/** Сколько раз за бой этим можно ударить: расход самого умения или сотворения, которое дало заклинание */
function poolOf(item, activity) {
  const linked = item.type === "spell" ? item.system.linkedActivity : null;
  const src = linked ?? activity;
  const owner = linked?.item ?? item;
  for (const t of src.consumption?.targets ?? []) {
    if (t.type === "activityUses" && Number(src.uses?.max)) return { key: `${owner.id}.${src.id}`, n: Number(src.uses.max), recharge: rechargeOf(src.uses) };
    if (t.type !== "itemUses") continue;
    const from = t.target ? owner.actor?.items.get(t.target) : owner;
    if (Number(from?.system.uses?.max)) return { key: from.id ?? from.uuid, n: Number(from.system.uses.max), recharge: rechargeOf(from.system.uses) };
  }
  return null;
}

/**
 * Какими ячейками заклинание можно сотворить: три старших круга, у каждого свой запас.
 * Нет подходящих ячеек (или все потрачены, когда считаем по текущему) — в бою его не сотворить;
 * заклинание «только ритуалом» — тоже: ритуал идёт десять минут
 */
function castings(item, actor, now = false) {
  const base = [{ up: 0, slot: null }];
  if (item.type === "spell" && item.system.method === "ritual" && !item.system.linkedActivity) return [];
  if (item.type !== "spell" || !(item.system.level > 0) || item.system.linkedActivity) return base;
  if (!CONFIG.DND5E.spellcasting?.[item.system.method]?.slots) return base;
  // Ячейки договора — в общий запас своего круга, как в helperOf: иначе бой по ходам тратит их дважды
  const byLevel = new Map();
  for (const [key, s] of Object.entries(actor.system.spells ?? {})) {
    const level = Number(s?.level ?? key.replace(/\D/g, "")) || 0;
    const n = Number(now ? s?.value : s?.max) || 0;
    if (n > 0 && level >= item.system.level) byLevel.set(level, (byLevel.get(level) ?? 0) + n);
  }
  const slots = [...byLevel].map(([level, n]) => ({ level, n })).sort((a, b) => b.level - a.level).slice(0, 3);
  return slots.map((s) => ({ up: s.level - item.system.level, slot: { key: `slot.spell${s.level}`, n: s.n } }));
}

/** Описание вместе с тем, что в него вставлено: у зачарованного оружия свойства лежат по ссылке @Embed на сам предмет */
async function fullText(item) {
  const text = String(item.system.description?.value ?? "");
  const uuids = [...text.matchAll(/@Embed\[(?:uuid=)?["']?([^\s\]"']+\.Item\.[^\s\]"'.]+)["']?[^\]]*\]/gi)].map((m) => m[1]);
  const parts = await Promise.all([...new Set(uuids)].map(async (uuid) => {
    try {
      return String((await fromUuid(uuid))?.system?.description?.value ?? "");
    } catch { return ""; }
  }));
  return [text, ...parts].join("<p></p>");
}

/** Есть ли у предмета то, что бьёт не всякого: довесок с уроном рядом с атакой */
const hasExtras = (item) => {
  const list = Array.from(item.system.activities ?? []);
  return list.some((a) => a.type === "attack") && list.some((a) => (a.type === "save" || a.type === "damage") && a.damage?.parts?.length);
};

/** Слова, по которым узнаётся условие активности: её поля и описание предмета */
function wordsOf(activity, text) {
  return {
    name: activity.name, condition: activity.activation?.condition, special: activity.target?.affects?.special, flavor: activity.description?.chatFlavor,
    code: [activity.useConditionText, activity.effectConditionText], description: text,
    formulas: text ? (activity.damage?.parts ?? []).map((p) => (p.custom?.enabled ? p.custom.formula : p.number && p.denomination ? `${p.number}d${p.denomination}` : "")) : []
  };
}

function actsOf(item, up = 0, slot = null, now = false, text = "") {
  const acts = [];
  let bad = false;
  const list = Array.from(item.system.activities ?? []);
  const attacks = list.filter((a) => a.type === "attack").length;
  const hasAttack = attacks > 0;
  // «Дверь в пространстве»: урон без спасброска рядом с телепортом — это урон себе при неудачном переносе
  const teleport = list.some((a) => a.type === "teleport");
  for (const a of list) {
    // Сотворение: само заклинание считается отдельной строкой
    if (a.type === "cast") continue;
    if (!["attack", "save", "damage"].includes(a.type)) continue;
    if (teleport && a.type === "damage") continue;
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
    const uses = slot ? null : usesOf(item, a);
    const act = { kind: a.type, damage, timing, via: type, rider, cost: Number(a.activation?.value) || 1, pool: slot ?? (uses ? { key: uses.key, n: now ? uses.now : uses.n, recharge: uses.recharge || 0 } : null) };
    if (count > 1) act.times = count;
    // «Погибель великана», «урон по нежити»: такой довесок (или вторая атака «по великану») не для любой цели
    const only = rider ? creatureLimit(wordsOf(a, text)) : a.type === "attack" && attacks > 1 ? creatureLimit(wordsOf(a, "")) : null;
    if (only) act.only = only;
    if (rider && onlyOnTwenty(wordsOf(a, text))) act.n20 = true;
    // Область и несколько целей: в бою по ходам такой удар достаётся не одному
    const tpl = a.target?.template;
    if (tpl?.type) act.area = { type: tpl.type, size: Number(tpl.size) || 0 };
    else if (Number(a.target?.affects?.count) > 1) act.targets = Number(a.target.affects.count);
    if (item.type === "spell") act.spell = true;
    if (a.type === "attack") {
      let toHit = null;
      try {
        const { parts, data } = a.getAttackData();
        toHit = resolveFormula(parts, data);
      } catch { /* помечаем ниже */ }
      if (!toHit) { bad = true; continue; }
      act.toHit = toHit.flat + toHit.dice;
      // Вид атаки: по нему ложатся бонусы «к рукопашным атакам оружием» и преимущество по лежачему
      act.at = a.actionType;
      act.melee = a.attack?.type?.value !== "ranged";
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
export async function snapshotEnemy(actor, { pc = false, now = false, nested = false } = {}) {
  const notes = new Set();
  // Что есть на листе, но в бой по ходам не попало (призыв по ПО на выбор и т. п.)
  const missed = new Set();
  const items = [];
  const refs = [];
  const support = [];
  let multiItem = null;
  const linked = await linkedSpells(actor);
  if (linked.lost) notes.add("spells");
  for (const item of [...actor.items, ...linked.out]) {
    if (isMultiattack(item)) { multiItem ??= item; continue; }
    if (!item.system?.activities) continue;
    // У персонажа в счёт идут подготовленные заклинания и надетое оружие
    if (pc && item.type === "spell" && item.system.level > 0 && item.system.canPrepare && !item.system.prepared) continue;
    try {
      support.push(...await supportOf(item, actor));
    } catch (err) {
      console.warn("encounter-mechanics | умение не разобрано", item.name, err);
    }
    if (pc && (item.type === "consumable" || (item.type === "weapon" && item.system.equipped === false))) continue;
    const ways = castings(item, actor, now);
    if (!ways.length) continue;
    const text = hasExtras(item) ? await fullText(item) : "";
    const [top, ...lower] = ways.map((c) => actsOf(item, c.up, c.slot, now, text));
    const { acts } = top;
    if (top.bad) notes.add("formula");
    const attacks = Array.from(item.system.activities).filter((a) => a.type === "attack");
    if (item.type !== "spell") {
      refs.push({
        id: item.id, name: item.name, attack: attacks.length > 0 && acts.some((a) => a.kind === "attack"),
        melee: attacks.some((a) => a.attack?.type?.value !== "ranged"), ranged: attacks.some((a) => a.attack?.type?.value === "ranged")
      });
    }
    // Призыв без своего урона («Призыв феи», «Духовное оружие»): существо встаёт на сторону заклинателя
    const summon = !nested && !acts.length && item.type === "spell" ? Array.from(item.system.activities).find((a) => a.type === "summon") : null;
    if (summon) {
      let pickId = null;
      for (const c of ways) {
        try {
          const one = await summonItem(item, summon, c.up, c.slot ?? usesPool(item, summon, now), pickId);
          pickId ??= one?.profile ?? null;
          if (one?.skip) missed.add(`${clean(item.name)}: ${one.skip}`);
          else if (one) items.push(one);
        } catch (err) {
          console.warn("encounter-mechanics | призыв не прочитался", item.name, err);
          missed.add(`${clean(item.name)}: error`);
        }
      }
      continue;
    }
    // Одно умение может работать и действием, и легендарным: делим по времени.
    // Длящееся заклинание — одной записью: сотворение и то, чем оно бьёт потом
    for (const list of [acts, ...lower.map((l) => l.acts)]) {
      const p = persistItem(item, list);
      if (p) items.push(p);
      else for (const x of splitByTiming(list)) items.push({ id: item.id, name: item.name, weapon: item.type === "weapon", ...x });
    }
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
  return { uuid: actor.uuid, name: actor.name, items: ordered, multi, legendary, notes: [...notes], missed: [...missed], body: bodyOf(actor), ...helperOf(actor, support) };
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
    ac: Number(s.attributes?.ac?.value) || 10, saves, dr: trait("dr"), di: trait("di"), dv: trait("dv"), ...frameOf(actor)
  };
}

/* --------------------------------- Призыв --------------------------------- */

/** Цель «вообще»: по ней выбираем, какой из вариантов призыва сильнее */
const PROBE = { hp: 60, ac: 15, saves: { str: 3, dex: 3, con: 3, int: 3, wis: 3, cha: 3 }, dr: [], di: [], dv: [] };

function usesPool(item, activity, now) {
  const uses = usesOf(item, activity);
  return uses ? { key: uses.key, n: now ? uses.now : uses.n, recharge: uses.recharge || 0 } : null;
}

/**
 * Призванное существо — как его соберёт dnd5e (хиты, КД, атака и Сл заклинателя, круг), но в памяти:
 * временный актёр, ничего не создаётся и не сохраняется
 */
const SOURCES = new Map();
const sourceOf = (uuid) => {
  if (!SOURCES.has(uuid)) SOURCES.set(uuid, fromUuid(uuid).catch(() => null));
  return SOURCES.get(uuid);
};
/** «Число атак, равное половине круга заклинания»: в тексте формула, в мультиатаку её не прочесть */
const HALF_LEVEL = /половин\S*\s+круга|half\s+(of\s+)?(this|the)\s+spell.?s\s+level|summon\.level\s*\/\s*2/i;

async function summonedSnapshot(act, profile, level) {
  const src = profile.uuid ? await sourceOf(profile.uuid) : null;
  if (!src || src.documentName !== "Actor") return null;
  const { actorUpdates } = await act.getChanges(src, profile, {});
  const { effects = [], items = [], ...rest } = actorUpdates;
  const data = src.toObject();
  foundry.utils.mergeObject(data, foundry.utils.expandObject(rest));
  data.effects = [...(data.effects ?? []), ...effects];
  for (const u of items) {
    const it = data.items.find((x) => x._id === u._id);
    if (!it) continue;
    const { _id, effects: fx, ...other } = u;
    foundry.utils.mergeObject(it, foundry.utils.expandObject(other));
    if (fx) it.effects = fx;
  }
  const temp = new Actor.implementation(data);
  const enemy = await snapshotEnemy(temp, { nested: true });
  // Мультиатака духов: столько атак, сколько половина круга
  const multiItem = temp.items.find((i) => isMultiattack(i));
  if (multiItem && HALF_LEVEL.test(String(multiItem.system.description?.value ?? ""))) {
    const n = Math.max(1, Math.floor(level / 2));
    const attacks = enemy.items.filter((i) => i.timing === "action" && i.acts.some((a) => a.kind === "attack")).map((i) => i.id);
    if (enemy.multi?.routines?.length) enemy.multi.routines = enemy.multi.routines.map((r) => r.map((st, k) => (k === 0 ? { ...st, count: n } : st)));
    else if (attacks.length) enemy.multi = { routines: [[{ count: n, items: [...new Set(attacks)], any: true }]], text: `${n} ×` };
    enemy.notes = enemy.notes.filter((x) => x !== "multiattack");
  }
  let count = 1;
  try {
    count = Math.max(1, Math.round(Number(new Roll(String(profile.count || "1"), act.getRollData()).evaluateSync({ strict: false }).total) || 1));
  } catch { /* один */ }
  return { name: clean(temp.name), count, enemy, body: enemy.body };
}

/**
 * Заклинание призыва на одной ячейке: сотворение тратит ячейку и ход, существа встают на сторону заклинателя
 * и держатся, пока длится заклинание (и концентрация). Из нескольких видов («Призыв феи») — самый сильный.
 * Призыв «по ПО на выбор» в бою не угадать — помечаем
 */
async function summonItem(item, activity, up, pool, pickId = null) {
  const cast = timingOf(activity.activation?.type || item.system.activation?.type || "");
  if (cast !== "action" && cast !== "bonus") return null;
  if (activity.summon?.mode === "cr") return { skip: "summonCr" };
  let act = activity;
  if (up > 0) act = item.clone({ "system.level": item.system.level + up }, { keepId: true }).system.activities.get(activity.id) ?? activity;
  const level = Number(act.relevantLevel) || 0;
  const fits = (p) => (p.level?.min == null || level >= p.level.min) && (p.level?.max == null || level <= p.level.max);
  let best = null;
  // Вид выбираем на старшей ячейке, на младших берём тот же
  const all = Array.from(act.profiles ?? []).filter(fits);
  const list = pickId && all.some((p) => p._id === pickId) ? all.filter((p) => p._id === pickId) : all.slice(0, 5);
  for (const p of list) {
    const s = await summonedSnapshot(act, p, level);
    if (!s) continue;
    const dpr = enemyRound({ ...s.enemy, scale: 1 }, PROBE).expected * s.count;
    if (!best || dpr > best.dpr) best = { ...s, dpr, profile: p._id };
  }
  if (!best) return list.length ? { skip: "noActor" } : null;
  if (!(best.dpr > 0)) return { skip: "noDamage" };
  const rounds = roundsOf(item.system.duration);
  return {
    id: item.id, name: item.name, weapon: false, timing: cast, cost: 1, pool, acts: [], profile: best.profile,
    persist: { mode: "summon", rounds: Number.isFinite(rounds) && rounds > 0 ? rounds : 14400, conc: !!item.system.properties?.has?.("concentration"), again: [] },
    // Один хит («Призрачное оружие») — сила, а не существо: по нему не бьют
    summon: { key: `${item.id}@${level}`, name: best.name, count: best.count, enemy: best.enemy, body: best.body, ghost: !(best.body.hp > 1) }
  };
}

/**
 * Не длящийся урон, хотя заклинание длится: «Паутина» жжёт, только если её подожгли; «Сглаз» и «Метка охотника» —
 * довесок к своим попаданиям (его считает содействие); «Радужная стена» бьёт лишь того, кто сквозь неё идёт
 */
const NOT_PERSIST = /^(web|hex|hunters-mark|prismatic-wall)$|^паутина|^сглаз|метка охотника|радужная стена/i;

/**
 * Заклинание, которое бьёт не один раз: «Призрачные стражи», «Лунный луч», «Ведьмин снаряд», «Огненный клинок»…
 * Сотворение тратит ячейку и время сотворения; потом заклинание бьёт само каждый раунд (auto)
 * или за бонусное действие и действие (bonus, action), пока длится и пока держится концентрация.
 * Как оно бьёт потом, видно по времени активности: отличное от времени сотворения — это повтор;
 * без времени — само. Одна атака или область без отдельного повтора: область держится и бьёт сама,
 * атака повторяется действием; одиночный спасбросок («Шип разума») — один раз. Кроме того, отдельное сотворение плюс удар действием («Призыв молнии») —
 * удар и при сотворении, и действием потом.
 */
function persistItem(item, list) {
  if (item.type !== "spell" || NOT_PERSIST.test(item.identifier ?? "") || NOT_PERSIST.test(clean(item.name))) return null;
  const rounds = roundsOf(item.system.duration);
  if (!(rounds >= 2)) return null;
  const castVia = item.system.activation?.type ?? "";
  const cast = timingOf(castVia);
  if (cast !== "action" && cast !== "bonus") return null;
  const dmg = list.filter((a) => !a.rider);
  if (!dmg.length) return null;
  const riders = list.filter((a) => a.rider);
  let first = dmg.filter((a) => a.via === castVia);
  let later = dmg.filter((a) => a.via !== castVia);
  let mode;
  if (later.length) {
    const t = later[0].timing;
    mode = t === "action" || t === "bonus" ? t : "auto";
    later = later.filter((a) => (mode === "auto" ? !["action", "bonus"].includes(a.timing) : a.timing === mode));
  } else {
    const a = first[0];
    const castAct = Array.from(item.system.activities ?? []).some((x) => x.type === "utility" && (x.activation?.type ?? "") === castVia);
    if (castAct && a.timing === "action") mode = "action";
    else if (a.area) mode = "auto";
    else if (a.kind === "attack") mode = "action";
    else return null;
    later = [a];
  }
  const pool = dmg.find((a) => a.pool)?.pool ?? null;
  const again = later.map((a, k) => ({ id: `${item.id}~${k}${pool?.key ? "@" + pool.key : ""}`, name: item.name, timing: mode, acts: [a, ...(a.kind === "attack" ? riders : [])], pool: null }));
  return {
    id: item.id, name: item.name, weapon: false, timing: cast, cost: Number(item.system.activation?.value) || 1, pool,
    acts: first.length ? [...first, ...riders] : [],
    persist: { mode, rounds: Number.isFinite(rounds) ? rounds : 14400, conc: !!item.system.properties?.has?.("concentration"), again }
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
  const own = splitName(actor.name);
  const name = own.name;
  // Перевод Babele: английское имя — в флаге; ключ тот же, что у записи библиотеки (toEntry)
  const en = own.en || splitName(actor.flags?.babele?.originalName ?? "").en;
  const cr = s.details?.cr ?? null;
  return {
    uuid: actor.uuid, key: dedupeKey(en || actor.name), name, en,
    img: subjectImage(actor.img, actor.prototypeToken?.texture?.src), alt: fallbackImage(actor.prototypeToken?.texture?.src),
    cr, xp: cr === null ? 0 : xpForCr(cr, CONFIG.DND5E.CR_EXP_LEVELS), type: s.details?.type?.value ?? "", size: s.traits?.size ?? "",
    alignment: s.details?.alignment ?? "", good: isGood(s.details?.alignment)
  };
}

/* ---------------------------- Содействие с листа ---------------------------- */

const DURATION_ROUNDS = { inst: 0, turn: 1, round: 1, minute: 10, hour: 600, day: 14400, month: Infinity, year: Infinity, perm: Infinity, spec: Infinity, disp: Infinity, dstr: Infinity };
const CHANGE_MODES = { 0: "custom", 1: "multiply", 2: "add", 3: "downgrade", 4: "upgrade", 5: "override" };
const LONG_CAST = new Set(["minute", "hour", "day"]);
const clean = (name) => splitName(name).name;

function roundsOf(duration) {
  if (!duration) return 0;
  if (Number(duration.rounds) > 0) return Number(duration.rounds);
  if (Number(duration.seconds) > 0) return Math.max(1, Math.round(Number(duration.seconds) / 6));
  const n = DURATION_ROUNDS[duration.units ?? ""];
  if (n === undefined || n === 0) return 0;
  return Number.isFinite(n) ? n * (Number(duration.value) || 1) : n;
}

/** Сколько осталось применений: {key, n — всего, now — сейчас} */
function usesOf(item, activity) {
  const pool = poolOf(item, activity);
  if (!pool) return null;
  const linked = item.type === "spell" ? item.system.linkedActivity : null;
  const src = linked ?? activity;
  const owner = linked?.item ?? item;
  let now = pool.n;
  for (const t of src.consumption?.targets ?? []) {
    if (t.type === "activityUses" && Number(src.uses?.max)) now = Number(src.uses.max) - (Number(src.uses.spent) || 0);
    else if (t.type === "itemUses") {
      const from = t.target ? owner.actor?.items.get(t.target) : owner;
      const u = from?.system.uses;
      if (Number(u?.max)) {
        const stock = from.type === "consumable" ? Math.max(0, (Number(from.system.quantity) || 1) - 1) * Number(u.max) : 0;
        now = Number(u.max) - (Number(u.spent) || 0) + stock;
        pool.n = Number(u.max) + stock;
      }
    }
  }
  return { ...pool, now: Math.max(0, now) };
}

function changesOf(effect, rollData) {
  const out = [];
  for (const c of effect.system?.changes ?? effect.changes ?? []) {
    const raw = typeof c.value === "string" ? c.value : JSON.stringify(c.value ?? "");
    const row = { key: c.key, type: c.type ?? CHANGE_MODES[c.mode] ?? "add", raw: raw.slice(0, 200) };
    const key = String(c.key ?? "");
    if (/damage\.parts$/.test(key)) {
      // Зачарование: [[формула, вид урона], …]
      try {
        row.parts = JSON.parse(raw).map(([f, t]) => ({ ...(resolveFormula([f], rollData) ?? { dice: 0, flat: 0 }), types: t ? [t] : [] })).filter((p) => p.dice + p.flat > 0);
      } catch { /* останется неразобранным */ }
    } else if (/^-?\d+(\.\d+)?$/.test(raw.trim())) {
      row.avg = Number(raw); row.dice = 0; row.flat = row.avg;
    } else if (/[\dd@]/.test(raw) && !/^[\[{"]/.test(raw.trim()) && !/[=;]/.test(raw)) {
      const sign = /^\s*-/.test(raw) ? -1 : 1;
      const v = resolveFormula([raw.replace(/^\s*[+-]\s*/, "")], rollData);
      if (v) { row.dice = v.dice * sign; row.flat = v.flat * sign; row.avg = row.dice + row.flat; }
      const type = /\[([a-z]+)\]/i.exec(raw)?.[1]?.toLowerCase();
      if (type && CONFIG.DND5E.damageTypes?.[type]) row.dtype = type;
    }
    out.push(row);
  }
  return out;
}

/** Аура модуля Aura Effects: кому (свои, чужие), радиус, действует ли на носителя */
export function auraOf(effect) {
  const s = effect?.system;
  if (effect?.type !== "auraeffects.aura" || !s) return null;
  return { disp: Number(s.disposition) || 0, self: !!s.applyToSelf, size: Number(String(s.distanceFormula ?? "").replace(/[^\d.]/g, "")) || 0 };
}

/** Первое число «+2 к КД» из описания: парирование и ему подобные */
function plusOf(item) {
  const text = String(item.system.description?.value ?? "").replace(/<[^>]+>/g, " ");
  const m = /(?:добавля\S+|прибавля\S+|adds?)\s+(\d+)\s|\+\s?(\d+)\s*(?:к\s|to\s)/i.exec(text);
  return m ? Number(m[1] ?? m[2]) : 0;
}

/** Умения, которыми существо помогает своим или мешает чужим: баффы, лечение, помехи, реакции */
async function supportOf(item, actor) {
  const out = [];
  if (!item.system?.activities) return out;
  const name = clean(item.name);
  const en = splitName(item.name).en;
  const strike = Array.from(item.system.activities).find((a) => a.type === "attack");
  // «Божественная помощь» творит заклинание бонусным действием: время лежит в зачаровании самого заклинания
  let recast = null;
  for (const e of item.effects ?? []) for (const c of e.system?.changes ?? e.changes ?? []) {
    if (!/(^|\.)activation$/.test(c.key ?? "")) continue;
    try { recast = (typeof c.value === "string" ? JSON.parse(c.value) : c.value)?.type ?? recast; } catch { /* оставляем как есть */ }
  }
  for (const a of item.system.activities) {
    if (a.type === "cast" || a.type === "check" || a.type === "forward" || a.type === "order" || a.type === "teleport") continue;
    const base = {
      id: `${item.id}.${a.id}`, item: item.id, name, en, ident: item.system.identifier ?? item.identifier ?? "", kind: item.type, act: a.type,
      level: item.type === "spell" ? Number(item.system.level) || 0 : null
    };
    if (a.type === "summon" || a.type === "transform") { out.push({ ...base, effects: [] }); continue; }
    const refs = Array.from(a.applicableEffects ?? a.effects ?? []);
    let rollData = null;
    const effects = [];
    for (const ref of refs) {
      // Эффект лежит в самом предмете или по ссылке (тогда getEffect отдаёт обещание)
      const e = item.effects?.get?.(ref._id) ?? await Promise.resolve(ref.getEffect?.()).catch(() => null);
      if (!e || (e.type === "enchantment" && a.type !== "enchant")) continue;
      rollData ??= a.getRollData?.() ?? {};
      effects.push({ name: clean(e.name ?? ""), onSave: !!ref.onSave, statuses: Array.from(e.statuses ?? []), changes: changesOf(e, rollData), rounds: roundsOf(e.duration), aura: auraOf(e) });
    }
    let heal = null;
    if (a.type === "heal") {
      const { list } = damageOf(a);
      const avg = list.reduce((n, d) => n + d.dice + d.flat, 0);
      const types = new Set([...(a.healing?.types ?? []), ...list.flatMap((d) => d.types)]);
      if (avg > 0) heal = { avg, temp: types.has("temphp") };
    }
    const reaction = a.activation?.type === "reaction";
    if (!effects.length && !heal && !(reaction && a.type === "utility")) continue;
    const act = recast && item.type === "spell" && a.activation?.type === "action" ? recast : (a.activation?.type ?? "");
    const tpl = a.target?.template?.type ? { type: a.target.template.type, size: Number(a.target.template.size) || 0 } : null;
    let type = a.target?.affects?.type ?? "";
    if (!type && !tpl && a.range?.units === "self") type = "self";
    const opt = {
      ...base, timing: timingOf(act), when: act, cast: LONG_CAST.has(act) ? "long" : "", conc: !!a.duration?.concentration, rounds: roundsOf(a.duration),
      target: { type, count: Number(a.target?.affects?.count) || 0, area: tpl },
      pool: usesOf(item, a), slot: item.type === "spell" && item.system.level > 0 && !item.system.linkedActivity && CONFIG.DND5E.spellcasting?.[item.system.method]?.slots ? Number(item.system.level) : 0,
      dc: 0, ability: "", attack: null, dmg: false, heal, effects, n: plusOf(item)
    };
    if (a.type === "save") {
      opt.dc = Number(a.save?.dc?.value) || 0;
      opt.ability = Array.from(a.save?.ability ?? [])[0] ?? "dex";
      if (!opt.dc) continue;
    }
    if (a.type === "attack") {
      try {
        const { parts, data } = a.getAttackData();
        const toHit = resolveFormula(parts, data);
        if (toHit) opt.attack = toHit.flat + toHit.dice;
      } catch { /* без шанса попадания помеху не посчитать */ }
      if (opt.attack === null) continue;
    }
    if (["attack", "save", "damage"].includes(a.type)) opt.dmg = (a.damage?.parts?.length ?? 0) > 0 || !!a.damage?.includeBase;
    // Спасбросок при том же ударе (паралич от когтей): ложится, если удар попал
    if (strike && a.type !== "attack" && (opt.timing === "other" || item.type === "weapon")) {
      try {
        const { parts, data } = strike.getAttackData();
        const toHit = resolveFormula(parts, data);
        if (toHit) { opt.attack = toHit.flat + toHit.dice; opt.dmg = true; opt.timing = timingOf(strike.activation?.type ?? ""); }
      } catch { /* останется отдельным умением */ }
    }
    out.push(opt);
  }
  // Постоянная аура предмета: пока он надет, действует на своих (или чужих) вокруг
  if (item.system.equipped !== false) {
    for (const e of item.effects ?? []) {
      const aura = auraOf(e);
      if (!aura || !e.transfer || e.disabled) continue;
      out.push({
        id: `${item.id}.aura.${e.id}`, item: item.id, name: clean(e.name ?? item.name), en, ident: "", kind: item.type, act: "aura", level: null, timing: "passive", when: "aura", cast: "",
        conc: false, rounds: Infinity, target: { type: aura.disp < 0 ? "enemy" : "ally", count: 0, area: { type: "radius", size: aura.size } }, pool: null, slot: 0,
        dc: 0, ability: "", attack: null, dmg: false, heal: null, n: 0,
        effects: [{ name: clean(e.name ?? ""), onSave: false, statuses: Array.from(e.statuses ?? []), changes: changesOf(e, actor.getRollData?.() ?? {}), rounds: Infinity, aura }]
      });
    }
  }
  return out;
}

/** Черты: по ним ядро узнаёт то, чего в данных нет («Тактика стаи», «Аура защиты») */
function traitsOf(actor) {
  const out = [];
  const bard = actor.system.scale?.bard?.["bardic-inspiration"] ?? actor.system.scale?.bard?.inspiration;
  for (const item of actor.items) {
    if (item.type !== "feat") continue;
    const u = item.system.uses;
    const t = { item: item.id, name: clean(item.name), en: splitName(item.name).en, ident: item.system.identifier ?? "", n: plusOf(item) };
    if (Number(u?.max)) t.uses = { key: `uses.${item.id}`, n: Number(u.max), now: Math.max(0, Number(u.max) - (Number(u.spent) || 0)) };
    if (/bardic inspiration|вдохновение/i.test(item.name) && bard) t.value = averageFormula(String(bard.formula ?? bard))?.dice ?? 0;
    out.push(t);
  }
  return out;
}

/** Всё, что нужно расчёту содействия, кроме ударов и тела */
function helperOf(actor, support) {
  const s = actor.system;
  const slots = {}, slotsNow = {};
  for (const [key, slot] of Object.entries(s.spells ?? {})) {
    const level = Number(slot?.level ?? key.replace(/\D/g, "")) || 0;
    if (!(Number(slot?.max) > 0) || !level) continue;
    slots[level] = (slots[level] ?? 0) + Number(slot.max);
    slotsNow[level] = (slotsNow[level] ?? 0) + (Number(slot.value) || 0);
  }
  const abil = {};
  for (const [id, a] of Object.entries(s.abilities ?? {})) abil[id] = Number(a.mod) || 0;
  return {
    support, traits: traitsOf(actor), slots, slotsNow, abil, prof: Number(s.attributes?.prof) || 2, type: creatureOf(actor),
    has: Array.from(actor.appliedEffects ?? actor.effects ?? []).filter((e) => !e.disabled).map((e) => clean(e.name ?? ""))
  };
}

/* ------------------------------ Удары персонажа ------------------------------ */

const EXTRA_ATTACK = [
  [/three-extra-attacks|three extra attacks|три дополнительны/i, 4],
  [/two-extra-attacks|two extra attacks|две дополнительны/i, 3],
  [/^extra-attack$|extra attack|дополнительная атака/i, 2]
];
const SNEAK = /^sneak-attack$|sneak attack|скрытая атака/i;

/**
 * Персонаж как боец: те же удары, что считаются у врагов, но только надетое оружие и подготовленные заклинания.
 * now — ячейки и применения берутся текущие, а не полные.
 */
export async function snapshotFighter(actor, { now = false } = {}) {
  const snap = await snapshotEnemy(actor, { pc: true, now });
  let attacks = 1;
  for (const item of actor.items) {
    if (item.type !== "feat") continue;
    // identifier и имя — порознь: «^extra-attack$» на склейке не совпадёт
    for (const [re, n] of EXTRA_ATTACK) if (re.test(item.system.identifier ?? "") || re.test(item.name)) attacks = Math.max(attacks, n);
    if (SNEAK.test(item.system.identifier ?? "") || SNEAK.test(item.name)) {
      const acts = actsOf(item).acts.filter((a) => a.damage.length);
      if (acts.length) snap.once = [{ damage: acts[0].damage }];
    }
  }
  const weapons = snap.items.filter((i) => i.weapon && i.timing === "action").map((i) => i.id);
  if (attacks > 1 && weapons.length) snap.multi = { routines: [[{ count: attacks, items: [...new Set(weapons)], any: true }]], text: `${attacks} ×` };
  return snap;
}
