/** Проверка считающего ядра без Foundry: node tools/selftest.mjs. Ответы посчитаны руками. */
import { partyThresholds, rate, xpForCr, multiplier2014, targetWindow, BUDGET_2024, TARGETS } from "../scripts/core/difficulty.mjs";
import { readiness, partyReadiness, blendWeights } from "../scripts/core/readiness.mjs";
import { mergeTuning, CLASS_WEIGHTS, CLASS_DIE, DIE_WEIGHTS, PROGRESSION_WEIGHTS } from "../scripts/core/defaults.mjs";
import { averageFormula, parseMultiattack, hitChance, saveChance, failChance, activityDamage, itemDamage, enemyRound, oneShotCheck, projectileCount, enemySustained, allyShare, feudShare, itemStrikes, turnMenu, areaTargets, noAttacks } from "../scripts/core/damage.mjs";
import { simulate, battleRating, place, targetBand } from "../scripts/core/battle.mjs";
import { planSupport, readEffect } from "../scripts/core/support.mjs";
import { campOf, standOf, isHostile, uniqueKeys, packSides, unpackSides } from "../scripts/core/sides.mjs";
import { creatureLimit, suits, onlyOnTwenty } from "../scripts/core/riders.mjs";
import { dedupeKey, splitName, isGood, isProper } from "../scripts/core/names.mjs";
import { dedupe, filterEntries, resolveKeys } from "../scripts/core/library.mjs";
import { buildVariants, buildVsVariants, replacementFor, COMPOSITIONS } from "../scripts/core/builder.mjs";

let passed = 0, failed = 0;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
function ok(cond, name, got) {
  if (cond) passed++;
  else { failed++; console.log("✗", name, got === undefined ? "" : JSON.stringify(got)); }
}
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, got);
const is = (got, want, name, eps) => ok(near(got, want, eps), `${name} (ждали ${want})`, got);
const T = mergeTuning();

/* --- Опыт и пороги --- */
eq([0, 0.125, 0.25, 0.5, 1, 5, 30].map((c) => xpForCr(c)), [10, 25, 50, 100, 200, 1800, 155000], "опыт по опасности");
eq(xpForCr(null), 0, "без опасности опыта нет");
// Три пятых и один четвёртый: 3×500+250, 3×750+375, 3×1100+500
const P = [{ level: 5 }, { level: 5 }, { level: 5 }, { level: 4 }];
eq(partyThresholds(P), [1750, 2625, 3800], "бюджет 2024 по каждому персонажу");
eq(partyThresholds(P, "2014"), [875, 1750, 2625, 3800], "пороги 2014");
// Разные уровни: 1 и 20. По среднему (10,5) вышло бы иначе
eq(partyThresholds([{ level: 1 }, { level: 20 }]), [6450, 13275, 22100], "бюджет не по среднему уровню");
eq(partyThresholds([{ level: 5, readiness: 0.5 }, { level: 5, readiness: 0 }]), [250, 375, 550], "бюджет с готовностью");
eq(BUDGET_2024.length, 21, "таблица 2024 до 20 уровня");

const foes = [{ xp: 1800, qty: 1 }, { xp: 50, qty: 3 }];
eq(rate(foes, partyThresholds(P), "2024", 4).label, "moderate", "1950 из 1750/2625/3800 — средняя");
eq(rate([{ xp: 1750, qty: 1 }], [1750, 2625, 3800], "2024", 4).label, "low", "ровно низкая граница");
eq(rate([{ xp: 2626, qty: 1 }], [1750, 2625, 3800], "2024", 4).label, "high", "выше средней");
eq(rate([{ xp: 3801, qty: 1 }], [1750, 2625, 3800], "2024", 4).label, "extreme", "выше высокой");
eq(rate([], [1750, 2625, 3800]).label, null, "нет врагов — нет сложности");
eq(rate([{ xp: 10, qty: 1 }], [0, 0, 0], "2024", 1).label, "extreme", "отряд без сил");

eq([1, 2, 3, 6, 7, 10, 11, 14, 15].map((n) => multiplier2014(n, 4)), [1, 1.5, 2, 2, 2.5, 2.5, 3, 3, 4], "множитель 2014");
eq([1, 2, 15].map((n) => multiplier2014(n, 2)), [1.5, 2, 5], "маленький отряд — следующий множитель");
eq([1, 2, 15].map((n) => multiplier2014(n, 6)), [0.5, 1, 3], "большой отряд — предыдущий множитель");
// 4 врага ×2: 1950×2 = 3900 ≥ 3800 — смертельный
const r14 = rate(foes, partyThresholds(P, "2014"), "2014", 4);
eq([r14.xp, r14.mult, r14.value, r14.label], [1950, 2, 3900, "deadly"], "2014: 3900 — смертельный");
eq(rate([{ xp: 874, qty: 1 }], [875, 1750, 2625, 3800], "2014", 4).label, "trivial", "2014: ниже лёгкого");
eq(rate([{ xp: 875, qty: 1 }], [875, 1750, 2625, 3800], "2014", 4).label, "easy", "2014: ровно лёгкий");
eq(targetWindow("moderate", [1750, 2625, 3800]).min, 1751, "окно средней снизу");
eq(targetWindow("moderate", [1750, 2625, 3800]).max, 2625, "окно средней сверху");
eq(targetWindow("medium", [875, 1750, 2625, 3800], "2014").max, 2624, "окно 2014");

/* --- Готовность (примеры с макета) --- */
const fighter = {
  hp: { value: 44, max: 44 }, hd: { value: 5, max: 5 }, classes: [{ identifier: "fighter", levels: 5, progression: "none" }],
  resources: [{ name: "Второе дыхание", value: 1, max: 3 }, { name: "Всплеск действий", value: 0, max: 1 }]
};
// 57 + 8 + 35 × (1/3 + 0)/2 = 70,8333
is(readiness(fighter, T).value * 100, 70.8333, "воин 70,8 %", 1e-3);
const wizard = {
  hp: { value: 18, max: 27 }, hd: { value: 3, max: 5 }, classes: [{ identifier: "wizard", levels: 5, progression: "full" }],
  slots: [{ level: 1, value: 2, max: 4 }, { level: 2, value: 1, max: 3 }, { level: 3, value: 0, max: 2 }],
  resources: [{ name: "Магическое восстановление", value: 0, max: 1 }]
};
// 31×18/27=20,667 + 4×0,6=2,4 + 60×(2+2)/(4+6+6)=15 + 0
is(readiness(wizard, T).value * 100, 38.0667, "волшебник 38 %", 1e-3);
const rogue = { hp: { value: 30, max: 38 }, hd: { value: 4, max: 5 }, classes: [{ identifier: "rogue", levels: 5, progression: "none" }] };
// Ресурсов нет: 84/90×30/38 + 6/90×0,8 = 0,736842 + 0,053333
is(readiness(rogue, T).value * 100, 79.0175, "плут 79 %", 1e-3);
const full = structuredClone(wizard);
full.hp.value = 27; full.hd.value = 5; full.slots.forEach((s) => (s.value = s.max)); full.resources[0].value = 1;
is(readiness(full, T).value, 1, "полный волшебник — 100 %");
const dry = structuredClone(full);
dry.slots.forEach((s) => (s.value = 0));
is(readiness(dry, T).value * 100, 40, "маг без ячеек проседает до 40 %");
is(readiness({ ...full, hp: { value: 20, max: 27, temp: 7 } }, T).value, 1, "временные хиты считаются");
is(readiness({ ...full, hp: { value: 27, max: 27, temp: 20 } }, T).value, 1, "выше 100 % не бывает");
is(readiness({ ...full, hp: { value: 0, max: 27 } }, T).value, 0, "0 хитов — 0 %");
is(readiness({ ...full, exhaustion: 2 }, T).value, 0.8, "два уровня истощения");
is(readiness({ ...full, exhaustion: 6 }, T).value, 0, "шестое истощение — смерть");
is(readiness({ ...full, statuses: ["poisoned", "blinded", "concentrating"] }, T).value, 0.56, "отравлен и ослеплён: 0,8×0,7");
is(readiness({ ...full, statuses: ["paralyzed"] }, T).value, 0, "парализован — не боец");
// Колдун: договор 2×3 круг, осталась одна; 39 + 6 + 40×0,5 = 65 из 85
is(readiness({ hp: { value: 30, max: 30 }, hd: { value: 5, max: 5 }, classes: [{ identifier: "warlock", levels: 5, progression: "pact" }], slots: [{ level: 3, value: 1, max: 2, pact: true }] }, T).value, 65 / 85, "магия договора");
// Мультикласс 3 воин / 1 волшебник: хиты (57×3+31)/4 = 50,5; ячейки 60/4 = 15
const mc = blendWeights([{ identifier: "fighter", levels: 3, progression: "none" }, { identifier: "wizard", levels: 1, progression: "full" }], T);
eq(mc, { hp: 50.5, hd: 7, slots: 15, res: 27.5 }, "мультикласс по долям уровней");
eq(blendWeights([{ identifier: "witch", levels: 9, progression: "full" }], T), PROGRESSION_WEIGHTS.full, "незнакомый класс — по колдовству");
eq(blendWeights([{ identifier: "fighter", levels: 5, progression: "third" }], T).slots, 15, "мистический рыцарь получает долю ячеек");
eq(blendWeights([], T), PROGRESSION_WEIGHTS.none, "без класса");
// Классовый ресурс 0/1 и видовой 1/1 с весом 0,5: 0,5/1,5
is(readiness({ ...rogue, hp: { value: 38, max: 38 }, hd: { value: 5, max: 5 }, resources: [{ value: 0, max: 1 }, { value: 1, max: 1, minor: true }] }, T).value * 100, 90 + 10 / 3, "видовой ресурс весит половину", 1e-6);
ok(Object.entries(CLASS_WEIGHTS).every(([id, w]) => w.hd === DIE_WEIGHTS[CLASS_DIE[id]]), "вес костей хитов — по самой кости");
eq(blendWeights([{ identifier: "martyr", levels: 1, progression: "half", die: 12 }], T), { hp: 45, hd: 10, slots: 30, res: 15 }, "чужой класс к12");
eq(blendWeights([{ identifier: "psion", levels: 1, progression: "full", die: 6 }], T), { hp: 36, hd: 4, slots: 45, res: 15 }, "чужой класс к6");
eq(blendWeights([{ identifier: "psion", levels: 1, progression: "full", die: 6 }], mergeTuning({ progressions: { full: { hd: 20 } } })).hd, 20, "правку ГМа кость не перебивает");
ok(Object.values(CLASS_WEIGHTS).every((w) => w.hp + w.hd + w.slots + w.res === 100), "доли классов по 100");
ok(Object.values(PROGRESSION_WEIGHTS).every((w) => w.hp + w.hd + w.slots + w.res === 100), "запасные доли по 100");
const t2 = mergeTuning({ classes: { wizard: { slots: 0, hp: 90 } }, exhaustionStep: 0.2 });
eq([t2.classes.wizard.hp, t2.classes.wizard.hd, t2.exhaustionStep, CLASS_WEIGHTS.wizard.hp], [90, 4, 0.2, 31], "правки ГМа поверх исходных");
const bud = (l) => BUDGET_2024[l][2];
is(partyReadiness([{ level: 5, readiness: 1 }, { level: 5, readiness: 0.5 }], bud), 0.75, "готовность отряда");
is(partyReadiness([], bud), 1, "пустой отряд");

/* --- Формулы --- */
eq(averageFormula("2d6 + 4"), { dice: 7, flat: 4 }, "2d6+4");
eq(averageFormula("1d8+1d4-1"), { dice: 7, flat: -1 }, "1d8+1d4-1");
eq(averageFormula("(2+1)d6[fire]"), { dice: 10.5, flat: 0 }, "(2+1)d6");
eq(averageFormula("2 * (1d6 + 3)"), { dice: 7, flat: 6 }, "умножение");
eq(averageFormula("floor(7 / 2) + max(1, 3)"), { dice: 0, flat: 6 }, "функции");
eq(averageFormula("d20"), { dice: 10.5, flat: 0 }, "d20");
eq(averageFormula("-1 + 1d4"), { dice: 2.5, flat: -1 }, "минус впереди");
eq(averageFormula(""), { dice: 0, flat: 0 }, "пусто");
for (const bad of ["2d6kh1", "@mod", "1d6 + foo", "2d", "(1d4", "1d4*1d4", "1/0"]) eq(averageFormula(bad), null, `не выдумываем: ${bad}`);

/* --- Мультиатака --- */
const it = (id, name, attack = true, extra = {}) => ({ id, name, attack, ...extra });
const A = [it("rend", "Раздирание [Rend]"), it("bite", "Укус [Bite]"), it("claw", "Когти"), it("tail", "Хвост"), it("gaze", "Огненный взгляд [Gaze]", false)];
const flat = (r) => r.routines.map((x) => x.map((s) => `${s.count}${s.any ? "*" : ""}:${s.items.join("/")}`).join("+")).join(" | ");
const multi = (text, want, name, items = A) => eq(flat(parseMultiattack(text, items)), want, name);
multi("<p>[[lookup @name]] совершает три атаки [[/item .rend]]{Раздиранием}.</p>", "3:rend", "ссылка на предмет");
multi("<p>Тролль совершает три атаки: одну Укусом и две Когтями. У тролля есть мультиатака.</p>", "1:bite+2:claw", "итог и разбивка");
multi("Зверь совершает две атаки: Укусом и Когтями.", "1:bite+1:claw", "по одной каждой");
multi("Зверь совершает две атаки Укусом или Когтями в любой комбинации.", "2:bite/claw", "на выбор");
multi("Зверь совершает три атаки Укусом, Когтями или Хвостом.", "3:bite/claw/tail", "перечень на выбор");
multi("Дао совершает либо три атаки Укусом, либо две атаки Хвостом.", "3:bite | 2:tail", "или одно, или другое");
multi("Великан совершает две атаки Укусом или две Хвостом.", "2:bite | 2:tail", "выбор — не сумма");
multi("Он совершает две атаки [[/item .bite]]{Укусом} и использует [[/item .gaze]]{Огненный взгляд}.", "2:bite+1:gaze", "и использует");
multi("Он совершает две атаки Когтями. Он может заменить одну из них Хвостом.", "2:claw", "замена не прибавляется");
multi("Кракен совершает две атаки Хвостом, каждую из которых можно заменить Укусом.", "2:tail", "замена в том же предложении");
multi("Существо трижды атакует когтями.", "3:claw", "трижды");
multi("Монстр совершает две атаки.", "2*:rend/bite/claw/tail", "без названия — любая");
multi("The giant makes two [[/item Rend]] attacks and one [[/item Bite]] attack.", "2:rend+1:bite", "английский");
multi("The dragon makes three [[/item .rend]] attacks.It can replace one attack with a use of [[/item .gaze]].", "3:rend", "слипшиеся предложения");
multi("Рыцарь совершает две атаки цепом.", "2:flail", "часть имени", [it("flail", "Цеп с железным черепом"), it("ray", "Луч болезни")]);
multi("Слизь совершает две атаки Ударом.", "2:hit", "имя существа не путаем с умением", [it("hit", "Удар"), it("merge", "Слияние", false)]);
ok(!parseMultiattack("Дух совершает число атак, равное половине круга заклинания.", A).ok, "число от круга заклинания не выдумываем");
ok(!parseMultiattack("Цель проходит испытание Силы.", A).ok, "не мультиатака");
ok(!parseMultiattack("", A).ok, "пустое описание");

/* --- Урон по цели --- */
is(hitChance(7, 13), 0.75, "+7 по КД 13");
is(hitChance(0, 30), 0.05, "не ниже 5 %");
is(hitChance(20, 10), 0.95, "не выше 95 %");
is(saveChance(2, 15), 0.4, "спасбросок +2 против 15");
is(saveChance(0, 25), 0, "спасбросок невозможен");
const atk = (dice, fl, toHit, types = ["slashing"]) => ({ kind: "attack", toHit, damage: [{ dice, flat: fl, types }] });
const mage = { name: "Волшебник", hp: 18, ac: 13, saves: { dex: 2 } };
// Тролль: 0,75×11 + 0,05×7 = 8,6
is(activityDamage(atk(7, 4, 7), mage).expected, 8.6, "удар тролля");
is(activityDamage(atk(7, 4, 7), { ...mage, dr: ["slashing"] }).expected, 4.3, "сопротивление");
is(activityDamage(atk(7, 4, 7), { ...mage, di: ["slashing"] }).expected, 0, "иммунитет");
is(activityDamage(atk(7, 4, 7), { ...mage, dv: ["slashing"] }).expected, 17.2, "уязвимость");
// Дыхание 28, Сл 15, +2: проходит 40 %, половина → 28×(0,6+0,2) = 22,4
const breath = { kind: "save", dc: 15, ability: "dex", onSave: "half", damage: [{ dice: 28, flat: 0, types: ["fire"] }] };
is(activityDamage(breath, mage).expected, 22.4, "спасбросок с половиной");
is(activityDamage({ ...breath, onSave: "none" }, mage).expected, 16.8, "спасбросок без урона");
// Укус 5,5 и яд 7 при попадании (Сл 11 Тел, +0 → проваливает 50 %): 0,6×5,5+0,05×3,5 + 0,6×3,5
const spider = { acts: [atk(3.5, 2, 4), { kind: "save", dc: 11, ability: "con", onSave: "none", rider: true, damage: [{ dice: 7, flat: 0, types: ["poison"] }] }] };
is(itemDamage(spider, mage).expected, 3.475 + 2.1, "яд только при попадании");

const troll = { items: [{ id: "rend", timing: "action", acts: [atk(7, 4, 7)] }], multi: { routines: [[{ count: 3, items: ["rend"] }]] }, legendary: 0 };
const wolf = { items: [{ id: "bite", timing: "action", acts: [atk(3.5, 2, 4)] }], multi: null, legendary: 0 };
is(enemyRound(troll, mage).expected, 25.8, "тролль за раунд");
is(enemyRound(troll, mage).full, 33, "тролль, всё попало");
const party = [mage, { name: "Плут", hp: 30, ac: 15, saves: {} }, { name: "Воин", hp: 44, ac: 18, saves: {} }, { name: "Лежит", hp: 0, ac: 10, saves: {} }];
const chk = oneShotCheck([{ name: "Тролль", qty: 1, enemy: troll }, { name: "Волк", qty: 3, enemy: wolf }], party);
// 25,8 + 3×3,475 = 36,225; плут 3×7,5 + 3×2,925 = 31,275 (0,65×11+0,35; 0,5×5,5+0,175)
is(chk[0].expected, 36.225, "все в волшебника");
is(chk[1].expected, 31.275, "все в плута");
// воин: 3×(0,5×11+0,35) + 3×(0,35×5,5+0,175) = 17,55 + 6,3
is(chk[2].expected, 23.85, "все в воина");
is(chk[0].full, 49.5, "всё попало: 33 + 16,5");
eq(chk.map((c) => c.kill), [true, true, false, false], "кого кладут");
eq(chk.map((c) => c.solo?.name ?? null).slice(0, 3), ["Тролль", null, null], "волшебнику хватит одного тролля");
eq(chk.map((c) => c.maybe), [false, false, true, false], "воина — только если всё попадёт");
// Бонусное и легендарные: 3 очка, хвост (1 очко) 5,5 и крылья (2 очка) 20 наверняка
const sure = (n) => [{ kind: "damage", damage: [{ dice: 0, flat: n, types: [] }] }];
const dragon = { items: [{ id: "a", timing: "action", acts: sure(10) }, { id: "b", timing: "bonus", acts: sure(4) }, { id: "t", timing: "legendary", cost: 1, acts: sure(5.5) }, { id: "w", timing: "legendary", cost: 2, acts: sure(20) }, { id: "r", timing: "reaction", acts: sure(99) }], multi: null, legendary: 3 };
is(enemyRound(dragon, mage).expected, 10 + 4 + 25.5, "действие + бонусное + 3 легендарных, без реакции");
// Мультиатака слабее дыхания — берётся дыхание
const bz = { items: [{ id: "x", timing: "action", acts: sure(3) }, { id: "br", timing: "action", acts: sure(30) }], multi: { routines: [[{ count: 2, items: ["x"] }]] } };
is(enemyRound(bz, mage).expected, 30, "выбирает худшее для персонажа");

/* --- Имена и библиотека --- */
eq(splitName("Скелет [Skeleton]"), { name: "Скелет", en: "Skeleton" }, "имя со скобками");
eq(splitName("Орёл / Eagle"), { name: "Орёл", en: "Eagle" }, "имя через косую");
eq(splitName("Abomination"), { name: "Abomination", en: "Abomination" }, "английское");
eq(splitName("Защитник (копейщик) [Bastion Defender (Spear)]").en, "Bastion Defender (Spear)", "скобки внутри");
ok(dedupeKey("Скелет [Skeleton]") === dedupeKey("Скелет / Skeleton") && dedupeKey("Skeleton") === dedupeKey("Скелет [Skeleton]"), "ключ по английскому имени");
ok(dedupeKey("Aku’mai") === dedupeKey("Аку’май [Aku'mai]"), "апострофы");
ok(dedupeKey("Волк") !== dedupeKey("Волк [Wolf]"), "чисто русское имя — отдельно");
const E = (uuid, name, source, rules, o = {}) => ({ uuid, name, source, rules, cr: 1, xp: 200, type: "undead", size: "med", habitat: [], book: "MM", ...o });
const lib = [
  E("1", "Скелет / Skeleton", "laaru", "2014"), E("2", "Скелет [Skeleton]", "ag", "2024", { habitat: ["urban"] }),
  E("3", "Skeleton", "srd", "2024"), E("4", "Волк [Wolf]", "ag", "2024", { type: "beast", habitat: ["forest"], cr: 0.25, xp: 50 }),
  E("5", "Призыв [Summon]", "ag", "2024", { cr: null }), E("6", "Орк / Orc", "laaru", "2014", { type: "humanoid", size: "lg", cr: 3 })
];
const ids = (l) => l.map((e) => e.uuid).sort().join("");
eq(ids(dedupe(lib, ["laaru", "ag", "srd"], "2024")), "2456", "2024 главнее, дублей нет");
eq(ids(dedupe(lib, ["laaru", "ag", "srd"], "order")), "1456", "по порядку библиотек");
eq(ids(dedupe(lib, ["srd", "ag"], "2014")), "1456", "2014 главнее");
eq(dedupe(lib, ["laaru"], "order").find((e) => e.uuid === "1").habitat, ["urban"], "среда от двойника");
eq(ids(filterEntries(lib, { order: ["ag"] })), "246", "без опасности не предлагаем");
eq(ids(filterEntries(lib, { sources: { ag: false } })), "36", "выключенная библиотека");
eq(ids(filterEntries(lib, { sources: { ag: false, srd: false } })), "16", "двойник из другой библиотеки остаётся");
eq(ids(filterEntries(lib, { rules: ["2014"] })), "16", "только 2014");
eq(ids(filterEntries(lib, { order: ["ag"], types: ["beast"] })), "4", "тип");
eq(ids(filterEntries(lib, { order: ["ag"], sizes: ["lg"] })), "6", "размер");
eq(ids(filterEntries(lib, { order: ["ag"], crMin: 0.25, crMax: 1 })), "24", "опасность");
eq(ids(filterEntries(lib, { order: ["ag"], habitats: ["forest"], anyHabitat: false })), "4", "среда строго");
eq(ids(filterEntries(lib, { order: ["ag"], habitats: ["forest"] })), "46", "среда и те, у кого не указана");
eq(ids(filterEntries(lib, { order: ["ag"], blacklist: [{ key: dedupeKey("Skeleton"), name: "Скелет" }] })), "46", "чёрный список накрывает всех двойников");
eq(ids(filterEntries(lib, { order: ["ag"], books: ["XX"] })), "", "источник");

// SRD, переведённый только по-русски: тот же скелет, арт — от двойника
const tr = resolveKeys([
  { ...E("a", "Скелет", "srd", "2024"), key: "ru:скелет", en: "", img: "icons/svg/mystery-man.svg" },
  { ...E("b", "Скелет", "ag", "2024"), key: "en:skeleton", en: "Skeleton", img: "skel.webp" },
  { ...E("c", "Стрелок", "ag", "2024"), key: "ru:стрелок", en: "" }
]);
eq(tr.map((e) => e.key), ["en:skeleton", "en:skeleton", "ru:стрелок"], "русское имя находит английский ключ");
eq(dedupe(tr, ["srd", "ag"], "order").map((e) => [e.uuid, e.img]), [["a", "skel.webp"], ["c", undefined]], "дублей нет, арт от двойника");
eq(resolveKeys([{ name: "Стрелок", en: "Archer", key: "en:archer" }, { name: "Стрелок", en: "Scout", key: "en:scout" }, { name: "Стрелок", en: "", key: "ru:стрелок" }])[2].key, "ru:стрелок", "спорное имя не склеиваем");

eq(["Принципиальный Добрый", "хаотичная добрая", "Нейтрально-добрый", "Нейтральны добрый", "Lawful Good", "ХД"].map(isGood), [true, true, true, true, true, true], "добрые");
eq(["любое не доброе", "любое недоброе", "любое мировоззрение кроме доброго", "any non-good", "нейтральный добрый (50%) или нейтральный злой (50%)", "Chaotic Evil", "Unaligned", "любое", "", undefined].map(isGood), new Array(10).fill(false), "не добрые");
eq(ids(filterEntries(lib.map((e) => ({ ...e, good: e.uuid === "4" })), { order: ["ag"], skipGood: true })), "26", "добрых во враги не берём");

eq(["Бром Мартиков", "Шипболдт «Шип» Дёрст", "Лали Горбани", "Гигантский паук", "Призрак", "Bandit Captain", "Огр (вид 2)"].map(isProper), [true, true, true, false, false, false, false], "имя с фамилией");
{
  const one = pool0();
  for (const composition of ["equals", "horde", "bossMinions"]) {
    const v = buildVariants({ pool: one, thresholds: partyThresholds(P), partySize: 4, target: "moderate", composition, rng: Math.random });
    ok(v.length > 0 && v.every((x) => x.foes.every((f) => !f.entry.unique || f.qty === 1)), `${composition}: именные поодиночке`, v.length);
  }
}
function pool0() {
  return [0.25, 0.5, 1, 2, 3, 4, 5].flatMap((cr) => [0, 1, 2, 3, 4, 5].map((k) => ({ key: `p${cr}-${k}`, cr, xp: xpForCr(cr), type: "beast", unique: k < 2 })));
}

/* --- Подбор --- */
let seed = 7;
const rng = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pool = [];
for (const cr of [0.125, 0.25, 0.5, 1, 2, 3, 4, 5, 6, 7, 8]) for (let k = 0; k < 12; k++) {
  pool.push({ uuid: `${cr}-${k}`, key: `${cr}-${k}`, name: `c${cr}-${k}`, cr, xp: xpForCr(cr), type: k % 2 ? "undead" : "beast" });
}
for (const rules of ["2024", "2014"]) {
  const thresholds = partyThresholds(P, rules);
  for (const target of TARGETS[rules]) for (const composition of COMPOSITIONS) {
    const v = buildVariants({ pool, thresholds, rules, partySize: 4, target, composition, rng });
    const tag = `${rules} ${target} ${composition}`;
    ok(v.length >= 3 && v.length <= 5, `${tag}: 3–5 вариантов`, v.length);
    const w = targetWindow(target, thresholds, rules);
    ok(v.every((x) => x.rating.value >= w.min && x.rating.value <= w.max), `${tag}: в заказанной сложности`, v.map((x) => x.rating.value));
    ok(v.every((x) => new Set(x.foes.map((f) => f.entry.key)).size === x.foes.length), `${tag}: без повторов внутри`);
    if (composition === "boss") ok(v.every((x) => x.foes.length === 1 && x.foes[0].qty === 1), `${tag}: один враг`);
    if (composition === "bossMinions") ok(v.every((x) => x.foes.length === 2 && x.foes[0].qty === 1 && x.foes[1].qty >= 2 && x.foes[0].entry.xp >= 3 * x.foes[1].entry.xp), `${tag}: босс и свита`);
    if (composition === "horde") ok(v.every((x) => x.rating.count >= 5), `${tag}: стая от пяти`);
  }
}
const th = partyThresholds(P);
// Союзник 1100 при доле 0,5 оттягивает 550: 1950 − 550 = 1400, низкая
eq([rate(foes, th, "2024", 4, 550).value, rate(foes, th, "2024", 4, 550).label], [1400, "low"], "союзники оттягивают опыт");
eq(rate(foes, th, "2024", 4, 9999).value, 0, "меньше нуля не бывает");
const allyPool = [0.5, 1, 2, 3, 4].flatMap((cr) => [0, 1, 2].map((k) => ({ key: `ally${cr}-${k}`, name: `a${cr}`, cr, xp: xpForCr(cr), type: "humanoid", unique: k === 0 })));
for (const rules of ["2024", "2014"]) for (const composition of COMPOSITIONS) {
  const thr = partyThresholds(P, rules), target = TARGETS[rules][1];
  const vs = buildVsVariants({ pool, allyPool, reliefShare: 0.5, thresholds: thr, rules, partySize: 4, target, composition, count: 20, rng });
  const w = targetWindow(target, thr, rules);
  ok(vs.length >= 3, `VS ${rules} ${composition}: есть варианты`, vs.length);
  ok(vs.every((v) => v.foes.some((f) => f.side === "ally") && v.foes.some((f) => f.side !== "ally")), `VS ${rules} ${composition}: обе стороны`);
  ok(vs.filter((v) => v.inside).every((v) => v.rating.value >= w.min && v.rating.value <= w.max
    && v.rating.value === Math.round(v.rating.xp * v.rating.mult - Math.round(v.allyXp * 0.5))), `VS ${rules} ${composition}: опыт минус союзники в окне`);
  ok(vs.every((v) => v.foes.every((f) => f.side !== "ally" || !f.entry.unique || f.qty === 1)), `VS ${rules} ${composition}: именной союзник один`);
}
// Снаряды, запас и вклад союзника
eq(projectileCount("magic-missile", "", { level: 3, cantrip: 0 }), 5, "Волшебная стрела 3 круга — 5 стрел");
eq(projectileCount("x", "Опаляющий луч [Scorching Ray]", { level: 2, cantrip: 0 }), 3, "Опаляющий луч по имени — 3 луча");
eq(projectileCount("eldritch-blast", "", { level: 0, cantrip: 2 }), 3, "Потусторонний разряд — 3 луча");
eq(projectileCount("eldritch-blast", "", { level: 0, cantrip: 2, dice: 16.5 }), 1, "рост уже в костях — не умножать");
eq(projectileCount("magic-missile", "", { level: 8, cantrip: 0, dice: 25 }), 1, "стрелы уже в формуле — не множить");
eq(projectileCount("magic-missile", "", { level: 3, cantrip: 0, dice: 7.5 }).toFixed(2), "1.67", "в формуле три стрелы из пяти");
eq(projectileCount("fireball", "Огненный шар", { level: 3, cantrip: 0 }), 0, "Огненный шар — не снаряды");
const dmg = (n, pool, times) => ({ id: `d${n}`, name: "d", timing: "action", cost: 1, pool, acts: [{ kind: "damage", damage: [{ dice: 0, flat: n, types: [] }], times }] });
const dummy = { hp: 100, hpNow: 100, ac: 10, saves: {}, dr: [], di: [], dv: [] };
eq(activityDamage(dmg(3, null, 5).acts[0], dummy).full, 15, "снаряды умножают урон");
const slotMage = { items: [dmg(30, { key: "s5", n: 1 }), dmg(28, { key: "s5", n: 1 }), dmg(20, { key: "s3", n: 1 }), dmg(5, null)], multi: null, legendary: 0, body: dummy };
eq(enemyRound(slotMage, dummy).expected, 30, "за раунд — сильнейшее");
eq(enemySustained(slotMage, dummy, 3), 55, "за три раунда ячейки кончаются: 30 + 20 + 5");
eq(enemySustained({ ...slotMage, items: [dmg(5, null)] }, dummy, 3), 15, "без запаса бьёт каждый раунд");
const brute = { items: [dmg(10, null)], multi: null, legendary: 0, body: dummy };
const sh = allyShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: brute }], 4);
eq([sh.dealt, sh.taken], [0.3, 0.2], "союзник: 30 из 100 хитов и пятая часть ударов");
const weak = allyShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: { ...brute, body: { ...dummy, hpNow: 3 } } }], 4);
ok(Math.abs(weak.dealt - 0.15) < 1e-9 && Math.abs(weak.taken - 0.1) < 1e-9, "раненый союзник падает раньше", weak);
eq(allyShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: { ...brute, body: { ...dummy, hpNow: 3 } } }], 4, { full: true }).dealt, 0.3, "«в полной силе» — полные хиты союзника");
eq(allyShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: null }], 4), null, "союзник не разобран — null");
// Отряд ни за кого: лагеря бьют и отряд из четырёх, и друг друга
const r4 = (o) => [o.one.dealt, o.one.taken, o.two.dealt, o.two.taken].map((v) => Math.round(v * 1e4) / 1e4);
eq(r4(feudShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: brute }], 4)), [0.06, 0.2, 0.06, 0.2], "драка лагерей: чужой лагерь бьёт сюда одним ударом из пяти и принимает пятую часть ударов");
eq(r4(feudShare([{ qty: 4, enemy: brute }], [{ qty: 1, enemy: brute }], 4)), [0.0375, 0.2, 0.2, 0.5], "четверо против одного: одиночке достаётся больше");
eq(feudShare([{ qty: 1, enemy: brute }], [{ qty: 1, enemy: null }], 4), null, "лагерь не разобран — null");
const lockAlly = { key: "G", name: "Герман", xp: 700, qty: 1, cr: 3, type: "humanoid" };
ok(buildVsVariants({ pool, allyPool, lockedAllies: [lockAlly], thresholds: th, partySize: 4, target: "moderate", composition: "bossMinions", count: 10, rng }).every((v) => v.foes.some((f) => f.entry.key === "G" && f.side === "ally" && f.locked)), "закреплённый союзник остаётся");
eq(buildVsVariants({ pool, allyPool: [], thresholds: th, partySize: 4, target: "moderate", composition: "boss", rng }), [], "нет союзников — нет VS");
const lk = [{ uuid: "L", key: "L", name: "Злодей", xp: 1100, qty: 1, cr: 4, type: "undead" }];
const lv = buildVariants({ pool, thresholds: th, partySize: 4, target: "moderate", composition: "bossMinions", locked: lk, rng });
ok(lv.length >= 3 && lv.every((x) => x.foes[0].entry.key === "L" && x.foes[0].locked && x.inside), "закреплённый остаётся во всех", lv.length);
eq(buildVariants({ pool: [], thresholds: th, partySize: 4, target: "moderate", composition: "boss", rng }), [], "пустая библиотека");
eq(buildVariants({ pool, thresholds: [0, 0, 0], partySize: 0, target: "moderate", composition: "boss", rng }), [], "пустой отряд");
const far = buildVariants({ pool: pool.filter((e) => e.cr < 1), thresholds: th, partySize: 4, target: "high", composition: "boss", rng });
ok(far.length > 0 && far.every((x) => !x.inside), "не нашлось — ближайшее с пометкой");
const cur = [{ entry: pool[0], qty: 3 }, { entry: pool[60], qty: 1 }];
const rep = replacementFor({ pool, foes: cur, index: 1, thresholds: th, partySize: 4, rng });
ok(rep && rep.key !== pool[60].key && rep.xp === pool[60].xp, "замена той же силы", rep);
const rep2 = replacementFor({ pool, foes: cur, index: 1, thresholds: th, partySize: 4, exclude: pool.filter((e) => e.cr === 4).map((e) => e.key), rng });
ok(rep2 && rep2.cr !== 4, "исключённых не предлагает", rep2?.cr);

/* --- Содействие: преимущество, помеха, доли --- */
{
  const hit10 = (extra = {}, target = {}) => activityDamage({ kind: "attack", toHit: 5, damage: [{ dice: 0, flat: 10, types: [] }], ...extra }, { ac: 16, ...target }).expected;
  // 21 + 5 − 16 = 10 из 20: попадает в половине случаев
  is(hit10(), 5, "обычный бросок: 50 %");
  is(hit10({ adv: 1 }), 7.5, "преимущество: 1 − 0,5² = 75 %");
  is(hit10({ dis: 1 }), 2.5, "помеха: 0,5² = 25 %");
  is(hit10({ adv: 1, dis: 1 }), 5, "преимущество и помеха гасят друг друга");
  is(hit10({}, { grantAdv: 0.5 }), 6.25, "преимущество по цели на половину боя");
  is(hit10({ melee: false }, { grantAdvMelee: 1, grantDisRanged: 1 }), 2.5, "по лежачему издали — с помехой");
  is(hit10({}, { grantAdvMelee: 1, grantDisRanged: 1 }), 7.5, "по лежачему в упор — с преимуществом");
  is(hit10({}, { grantAtk: -2 }), 4, "−2 к броскам по цели");
  // Паралич: попавший в упор удар — крит. 1к8 (4,5): 0,75 × 4,5 + 0,75 × 4,5
  is(activityDamage({ kind: "attack", toHit: 5, damage: [{ dice: 4.5, flat: 0, types: [] }] }, { ac: 16, grantAdv: 1, critMelee: 1 }).expected, 6.75, "парализованного в упор бьют критом");
  is(failChance("wis", 14, { saves: { wis: 2 } }), 0.55, "провал спасброска: Сл 14 против +2");
  is(failChance("wis", 14, { saves: { wis: 2 }, magicRes: true }, true), 0.3025, "устойчивость к магии: провал 0,55²");
  is(failChance("wis", 14, { saves: { wis: 2 }, magicRes: true }, false), 0.55, "устойчивость к магии не про удары");
  is(failChance("dex", 14, { saves: { dex: 2 }, saveAuto: { dex: 1 } }), 1, "парализованный проваливает Ловкость");
  is(failChance("dex", 14, { saves: { dex: 2 }, saveDis: { dex: 1 } }), 0.7975, "помеха на спасбросок: 1 − 0,45²");
  is(activityDamage({ kind: "damage", damage: [{ dice: 0, flat: 10, types: ["fire"] }] }, { drW: { fire: 0.5 } }).expected, 7.5, "сопротивление на половину боя");
  is(activityDamage({ kind: "damage", damage: [{ dice: 0, flat: 10, types: ["fire"] }] }, { dr: ["fire"], drW: { fire: 1 } }).expected, 5, "сопротивление дважды не считается");
  const sw = { id: "s", name: "Меч", timing: "action", weapon: true, pool: null, acts: [{ kind: "attack", toHit: 5, damage: [{ dice: 0, flat: 10, types: [] }], timing: "action" }] };
  const man = { items: [sw], multi: null, legendary: 0 };
  is(enemyRound({ ...man, scale: 0.5 }, { ac: 16 }).expected, 2.5, "полбоя выведен из строя — половина урона");
  is(enemyRound({ ...man, scale: 0.5 }, { ac: 16 }).full, 10, "«если всё попадёт» от помех не зависит");
  is(enemyRound({ ...man, once: [{ damage: [{ dice: 0, flat: 7, types: [] }] }] }, { ac: 16 }).expected, 8.5, "скрытая атака: раз в ход, если удар попал");
  is(enemyRound({ ...man, extra: 1 }, { ac: 16 }).expected, 10, "ускорение: ещё один удар оружием");
  is(enemySustained({ ...man, extra: 1, scale: 0.5 }, { ac: 16 }, 3), 15, "за три раунда: (5 + 5) × 3 × 0,5");
  eq(rate([{ xp: 1000, qty: 1 }], [1750, 2625, 3800], "2024", 4, 100, 1.2).value, 1080, "множитель содействия: (1000 − 100) × 1,2");
}

/* --- Содействие: чтение эффектов --- */
{
  const ch = (key, raw, avg, type = "add") => ({ key, raw, avg, type, dice: avg, flat: 0 });
  const bless = readEffect({ name: "Благословение", statuses: [], changes: [ch("system.bonuses.mwak.attack", "1d4", 2.5), ch("system.bonuses.abilities.save", "1d4", 2.5)] });
  eq([bless.patch.atk.mwak, bless.patch.save, bless.useful], [2.5, 2.5, true], "благословение: +к4 к атакам и спасброскам");
  const b6 = readEffect({ name: "Bless", statuses: [], changes: [ch("attack", "1d4", 2.5, "dnd5e.bonus"), ch("system.rolls.ability.save.bonus", "1d4", 2.5)] });
  eq([b6.patch.atk.rsak, b6.patch.atk.mwak, b6.patch.save], [2.5, 2.5, 2.5], "правило dnd5e 6: бонус к атаке — ко всем видам");
  const para = readEffect({ name: "Паралич", statuses: ["paralyzed"], changes: [] });
  eq([para.patch.incap, para.patch.grantAdv, para.patch.critMelee, para.patch.saveAuto.dex], [1, 1, 1, 1], "парализованный");
  const odd = readEffect({ name: "Странное", statuses: [], changes: [ch("system.traits.dm.amount.fire", "-3", -3), ch("system.attributes.movement.walk", "10", 10)] });
  eq([odd.useful, odd.unknown], [false, ["traits.dm.amount.fire"]], "непонятный ключ — в список, скорость — мимо");
  eq(readEffect({ name: "Обворожён", statuses: ["charmed"], changes: [] }).soft, ["charmed"], "состояние без чисел");
  const pfe = readEffect({ name: "Защита", statuses: [], changes: [ch("flags.midi-qol.grants.disadvantage.attack.all", "['fiend', 'undead']", null)] });
  eq(pfe.patch.byType, [{ field: "grantDis", types: ["fiend", "undead"] }], "помеха только по видам существ");
  eq(readEffect({ name: "Каменная кожа", statuses: [], changes: [ch("system.traits.dr.value", "slashing", null)] }).patch.dr, { slashing: 1 }, "сопротивление из эффекта");
}

/* --- Содействие: кто что применит --- */
{
  const sv = (n) => ({ str: n, dex: n, con: n, int: n, wis: n, cha: n });
  const body = (hp, ac, n = 0) => ({ hp, hpNow: hp, ac, saves: sv(n), dr: [], di: [], dv: [], ci: [] });
  const hit = (id, toHit, flat) => ({ id, name: id, timing: "action", weapon: true, pool: null, acts: [{ kind: "attack", toHit, damage: [{ dice: 0, flat, types: [] }], timing: "action", at: "mwak" }] });
  const ch = (key, raw, avg) => ({ key, raw, avg, type: "add", dice: avg, flat: 0 });
  const unit = (key, hp, ac, o = {}) => ({ key, name: key, qty: 1, hp, body: body(hp, ac, o.save ?? 0), enemy: o.hit ? { items: [o.hit], multi: null, legendary: 0 } : null, support: [], traits: [], slots: {}, ...o });
  const bless = {
    id: "b.a", item: "b", name: "Благословение", ident: "bless", kind: "spell", act: "utility", timing: "action", conc: true, rounds: 10, slot: 1,
    target: { type: "creature", count: 3 }, effects: [{ name: "Благословение", statuses: [], changes: [ch("system.bonuses.mwak.attack", "1d4", 2.5)] }]
  };
  const faith = { id: "f.a", item: "f", name: "Щит веры", ident: "shield-of-faith", kind: "spell", act: "utility", timing: "bonus", conc: true, rounds: 100, slot: 1, target: { type: "creature", count: 1 }, effects: [{ name: "Щит веры", statuses: [], changes: [ch("system.attributes.ac.bonus", "2", 2)] }] };
  const shield = { id: "s.a", item: "s", name: "Щит", ident: "shield", kind: "spell", act: "utility", timing: "reaction", rounds: 1, slot: 1, target: { type: "self" }, effects: [{ name: "Щит", statuses: [], rounds: 1, changes: [ch("system.attributes.ac.bonus", "5", 5)] }] };
  const hold = { id: "h.a", item: "h", name: "Удержание", ident: "hold-person", kind: "spell", act: "save", timing: "action", conc: true, rounds: 10, slot: 2, dc: 14, ability: "wis", target: { type: "creature", count: 1 }, effects: [{ name: "Парализованный", statuses: ["paralyzed"], changes: [ch("flags.midi-qol.OverTime", "turn=end,saveAbility=wis", null)] }] };
  const armor = { id: "m.a", item: "m", name: "Магический доспех", ident: "mage-armor", kind: "spell", act: "utility", timing: "action", rounds: 4800, slot: 1, target: { type: "creature", count: 1 }, effects: [{ name: "Магический доспех", statuses: [], changes: [{ key: "system.attributes.ac.calcs", raw: "mage", type: "add" }] }] };
  const dummy = unit("Чучело", 100, 16);

  // Никто никому не помогает: множитель 1
  const plain = planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) })], B: [dummy] });
  eq([plain.factor, plain.log.length, plain.skipped.length], [1, 0, 0], "без умений — без поправки");

  // Тактика стаи: 50 % → 75 %, урон врагов в полтора раза
  const wolf = { ...unit("Волк", 11, 12, { hit: hit("укус", 5, 10) }), qty: 2, traits: [{ item: "pt", name: "Тактика стаи", en: "Pack Tactics" }] };
  const pack = planSupport({ A: [unit("Воин", 50, 16)], B: [wolf] });
  is(pack.parts.foeDamage, 1.5, "тактика стаи: урон врагов ×1,5");
  eq([pack.log[0].name, pack.log[0].how, pack.log[0].times], ["Тактика стаи", "passive", 2], "тактика стаи у обоих волков — одной строкой");
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 1 }] }).parts.foeDamage, 1, "одинокому волку тактика стаи не помогает");
  // К первому удару она уже действует: 2 волка × 7,5
  const first = oneShotCheck([{ name: "Волк", qty: 2, enemy: pack.state("B", "Волк", "w1").enemy }], [{ name: "Воин", ...pack.state("A", "Воин", "w1").body }])[0];
  is(first.expected, 15, "ваншот видит тактику стаи");

  // Благословение: творится в первом раунде, действует 2,5 раунда из трёх — +2,083 к попаданию
  const priest = unit("Жрец", 30, 16, { support: [bless, faith], slots: { 1: 2 } });
  const blessed = planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), priest], B: [dummy] });
  is(blessed.parts.partyDamage, 1.2083333, "благословение: урон отряда +20,8 %", 1e-6);
  ok(blessed.log.some((e) => e.name === "Благословение" && e.conc && e.round === 1), "благословение — действием в первом раунде", blessed.log);
  ok(!blessed.log.some((e) => e.name === "Щит веры"), "вторая концентрация тому же жрецу не положена");
  is(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), { ...priest, slots: {} }], B: [dummy] }).factor, 1, "нет ячеек — нет благословения");
  is(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10), has: ["Благословение"] }), priest], B: [dummy] }).parts.partyDamage, 1, "уже благословлённого второй раз не благословляют");
  eq(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), priest], B: [dummy], enabled: false }).log, [], "выключено — никто ничего не накладывает");
  eq(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), priest], B: [dummy], quick: true }).log, [], "к первому удару благословить не успеют");

  // Удержание: провал 0,55, спасбросок каждый ход — 0,55 × (1 − 0,55³) / 0,45 / 3 от 2,5 раунда из трёх
  const brute = unit("Громила", 60, 15, { hit: hit("дубина", 5, 10), save: 2, type: "humanoid" });
  const mage = unit("Маг", 20, 12, { support: [hold, shield], slots: { 1: 3, 2: 1 } });
  const held = planSupport({ A: [{ ...mage, support: [hold] }], B: [brute] });
  is(held.parts.foeDamage, 1 - 2.5 / 3 * 0.55 * (1 - 0.55 ** 3) / 0.45 / 3, "удержание: враг пропускает часть боя", 1e-6);
  is(held.log[0].chance, 0.55 * (1 - 0.55 ** 3) / 0.45 / 3, "шанс и срок удержания", 1e-6);
  eq(planSupport({ A: [{ ...mage, support: [hold] }], B: [{ ...brute, traits: [{ item: "lr", name: "Легендарное сопротивление", en: "Legendary Resistance", uses: { n: 3 } }] }] }).log, [], "легендарное сопротивление: удерживать бесполезно");
  eq(planSupport({ A: [{ ...mage, support: [hold] }], B: [{ ...brute, body: { ...brute.body, ci: ["paralyzed"] } }] }).log, [], "иммунного к параличу не удержать");
  // Щит: реакция, +5 КД все три раунда (ячеек три) — и к первому удару тоже
  const guarded = planSupport({ A: [{ ...mage, support: [shield] }], B: [brute], quick: true });
  eq([guarded.log[0].how, guarded.state("A", "Маг", "w1").body.ac], ["reaction", 17], "щит реакцией: КД 12 → 17");
  is(guarded.parts.foeDamage, 0.45 / 0.7, "щит: попадают 45 % вместо 70 %", 1e-6);
  eq(planSupport({ A: [{ ...mage, support: [shield], slots: { 1: 1 } }], B: [brute] }).state("A", "Маг", "w").body.ac, 12 + 5 / 3, "одна ячейка — щит на один раунд из трёх");

  // Магический доспех: без доспеха 13 + Ловкость, заранее; в доспехе не работает
  const robe = (o = {}) => ({ ...unit("Маг", 20, 11, { support: [armor], slots: { 1: 1 } }), body: { ...body(20, 11), dex: 2, ...o } });
  const pre = planSupport({ A: [robe()], B: [brute], quick: true });
  eq([pre.log[0].how, pre.state("A", "Маг", "w1").body.ac], ["pre", 15], "магический доспех до боя: КД 11 → 15");
  eq(planSupport({ A: [robe({ armored: true })], B: [brute], quick: true }).log, [], "в доспехе магический доспех не нужен");

  // Лечение: 8 хитов бонусным действием, пока есть ячейки
  const word = { id: "w.a", item: "w", name: "Лечащее слово", ident: "healing-word", kind: "spell", act: "heal", timing: "bonus", rounds: 0, slot: 1, target: { type: "creature", count: 1 }, heal: { avg: 8 }, effects: [] };
  const healed = planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), unit("Жрец", 30, 16, { support: [word], slots: { 1: 2 } })], B: [brute] });
  // Каждому достанется по 7,5: больше этого лечить незачем, второе слово уходит второму
  eq([healed.heal.A, healed.log[0].times, healed.log[0].to], [15, 2, ["Воин", "Жрец"]], "два лечащих слова: не больше ран и не в одного");
  is(healed.parts.partyHp, 95 / 80, "лечение идёт в запас хитов отряда: 80 + 15");

  // Чего посчитать нельзя — в список
  const odd = [
    { id: "x1", item: "x1", name: "Призыв зверей", kind: "spell", act: "summon", effects: [] },
    { id: "x2", item: "x2", name: "Невидимость", ident: "invisibility", kind: "spell", act: "utility", timing: "action", conc: true, rounds: 600, slot: 2, target: { type: "creature", count: 1 }, effects: [{ name: "Невидимый", statuses: ["invisible"], changes: [] }] },
    { id: "x3", item: "x3", name: "Убежище духа", kind: "spell", act: "utility", timing: "action", rounds: 10, slot: 1, target: { type: "creature", count: 1 }, effects: [{ name: "Убежище духа", statuses: [], changes: [] }] },
    { id: "x4", item: "x4", name: "Очарование", kind: "spell", act: "save", timing: "action", rounds: 10, slot: 1, dc: 13, ability: "wis", target: { type: "creature", count: 1 }, effects: [{ name: "Обворожён", statuses: ["charmed"], changes: [] }] }
  ];
  const lost = planSupport({ A: [unit("Друид", 30, 14, { support: odd, slots: { 1: 3, 2: 2 } })], B: [brute] });
  eq(lost.skipped.map((s) => s.why), ["summon", "breaks", "noData", "soft"], "неучтённое названо по причинам");
  eq(lost.log, [], "неучтённое в расчёт не идёт");

  // Подвохи: на листе не сказано, когда срабатывает; узы делят урон; сон спадает от удара; выведенный из строя бросает спасбросок каждый ход
  const fear = { id: "q1", item: "q1", name: "Лик страха", kind: "feat", act: "save", timing: "other", when: "special", rounds: 10, dc: 15, ability: "wis", target: { type: "creature", count: 1 }, effects: [{ name: "Испуг", statuses: ["frightened"], changes: [] }] };
  const vague = planSupport({ A: [unit("Ведьма", 30, 13, { support: [fear] })], B: [brute] });
  eq([vague.log, vague.skipped.map((s) => s.why)], [[], ["noTiming"]], "без времени применения — не «всегда», а в список");
  const regen = { id: "q2", item: "q2", name: "Регенерация", kind: "feat", act: "heal", timing: "other", when: "turnStart", rounds: 0, target: { type: "self" }, heal: { avg: 5 }, effects: [] };
  const troll = planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) })], B: [{ ...brute, support: [regen] }] });
  eq([troll.log[0].how, troll.heal.B], ["passive", 15], "регенерация: каждый ход, три раунда по 5");
  const bond = { id: "q3", item: "q3", name: "Защитные узы", en: "Warding Bond", ident: "warding-bond", kind: "spell", act: "utility", timing: "action", rounds: 600, slot: 2, target: { type: "creature", count: 1 }, effects: [{ name: "Защитные узы", statuses: [], changes: [ch("system.attributes.ac.bonus", "1", 1), { key: "system.traits.dr.value", raw: "ALL", type: "add" }] }] };
  const bonded = planSupport({ A: [unit("Воин", 50, 16), unit("Жрец", 30, 16, { support: [bond], slots: { 2: 1 } })], B: [brute], quick: true }).state("A", "Воин", "w1").body;
  eq([bonded.ac, bonded.drW], [17, {}], "защитные узы: +1 к КД, а сопротивление — нет: урон уходит наложившему");
  const sleep = { ...hold, id: "q4", item: "q4", name: "Сон", ident: "sleep", effects: [{ name: "Спит", statuses: ["unconscious"], changes: [] }] };
  is(planSupport({ A: [{ ...mage, support: [sleep] }], B: [brute] }).parts.foeDamage, 1 - 0.55 / 3, "сон спадает от первого удара: один раунд из трёх", 1e-6);
  const plainHold = { ...hold, effects: [{ name: "Парализованный", statuses: ["paralyzed"], changes: [] }] };
  is(planSupport({ A: [{ ...mage, support: [plainHold] }], B: [brute] }).parts.foeDamage, held.parts.foeDamage, "спасбросок каждый ход — и без пометки в данных", 1e-9);

  eq(planSupport({ A: [{ ...mage, support: [hold] }], B: [{ ...brute, type: "giant" }] }).log, [], "удержание личности на великана не действует");
  const potion = { id: "q5", item: "q5", name: "Зелье лечения", kind: "consumable", act: "heal", timing: "bonus", rounds: 0, target: { type: "creature", count: 1 }, heal: { avg: 7 }, pool: { key: "q5", n: 4 }, effects: [] };
  const sober = planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10), support: [potion] })], B: [brute] });
  eq([sober.log, sober.skipped.map((s) => s.why)], [[], ["consumable"]], "зелья в расчёт не идут, но названы");
  // Заклинание с уроном и помехой: ячейка одна — помеха на треть боя, а не на весь
  const flood = { id: "q6", item: "q6", name: "Потоп", kind: "spell", act: "save", timing: "action", dmg: true, rounds: 1, slot: 3, dc: 14, ability: "wis", target: { type: "creature", count: 0 }, effects: [{ name: "Потоп", statuses: ["poisoned"], changes: [] }] };
  const wet = (slots) => planSupport({ A: [unit("Ведьма", 30, 13, { support: [flood], slots, enemy: { items: [{ id: "q6", name: "Потоп", timing: "action", pool: null, acts: [] }], multi: null, legendary: 0 } })], B: [{ ...brute, qty: 5 }] });
  // Попадание 65 %, с помехой 42,25 %; помеха лежит 2,5/3 боя × 0,55 провала — на троих из пяти
  is(wet({ 3: 3 }).parts.foeDamage, 1 - 3 / 5 * (2.5 / 3 * 0.55) * 0.35, "без указанной области помеха накрывает троих из пяти", 1e-9);
  is((1 - wet({ 3: 1 }).parts.foeDamage) * 3, 1 - wet({ 3: 3 }).parts.foeDamage, "одна ячейка вместо трёх — втрое слабее", 1e-9);
  eq(wet({}).log, [], "нет ячеек — нет и помехи");
  // Аура модуля Aura Effects: свои вокруг носителя, кроме него самого
  const banner = { id: "q7", item: "q7", name: "Знамя", kind: "equipment", act: "aura", timing: "passive", when: "aura", rounds: Infinity, target: { type: "ally", count: 0, area: { type: "radius", size: 30 } }, effects: [{ name: "Знамя", statuses: [], changes: [ch("system.attributes.ac.bonus", "1", 1)], aura: { disp: 1, self: false, size: 30 } }] };
  const ring = planSupport({ A: [unit("Знаменосец", 40, 16, { support: [banner] }), unit("Воин", 50, 16), unit("Плут", 30, 14)], B: [brute], quick: true });
  eq(["Знаменосец", "Воин", "Плут"].map((n) => ring.state("A", n, "w1").body.ac), [16, 17, 15], "аура: +1 к КД своим вокруг, носителю — нет");

  // «Сам по себе»: своя команда внутри стороны. Волк бьёт на 5, со стаей на 7,5; громила на 5
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 1 }, brute] }).parts.foeDamage, 12.5 / 10, "волк рядом с громилой: стая есть");
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 1, solo: true }, brute] }).parts.foeDamage, 1, "волк сам по себе: стаи у него нет");
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 2, solo: true }, brute] }).parts.foeDamage, 20 / 15, "двое волков сами по себе — стая друг другу");
  eq(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10) }), { ...priest, solo: true }], B: [dummy] }).log, [], "жрец сам по себе чужих не благословляет");
  is(planSupport({ A: [unit("Воин", 50, 16, { hit: hit("меч", 5, 10), solo: true }), priest], B: [dummy] }).parts.partyDamage, 1, "и того, кто сам по себе, не благословляют");
  is(planSupport({ A: [{ ...mage, support: [hold], solo: true }], B: [brute] }).parts.foeDamage, held.parts.foeDamage, "помехи врагу от этого не зависят", 1e-9);

  // Лагеря: отряд ни за кого — оба лагеря ему враги, но друг другу не помогают
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 1, camp: "foe" }, { ...brute, camp: "ally" }] }).parts.foeDamage, 1, "волк и громила из разных лагерей: стаи нет");
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 1, camp: "foe" }, { ...brute, camp: "foe" }] }).parts.foeDamage, 12.5 / 10, "из одного лагеря — стая есть");
  is(planSupport({ A: [unit("Воин", 50, 16)], B: [{ ...wolf, qty: 2, camp: "foe", solo: true }, { ...brute, camp: "foe" }] }).parts.foeDamage, 20 / 15, "«сам по себе» внутри лагеря работает как раньше");

  // Обе стороны разом: порядок величин и состав
  const cap = { ...unit("Капитан", 39, 17, { hit: hit("меч", 4, 9) }), traits: [{ item: "ld", name: "Лидерство", en: "Leadership" }] };
  const both = planSupport({ A: [unit("Воин", 44, 18, { hit: hit("меч", 7, 8), save: 3 }), { ...priest, key: "Жрец", hp: 31 }, { ...mage, hp: 18 }], B: [{ ...wolf, qty: 3 }, cap] });
  ok(both.log.some((e) => e.side === "A" && e.by === "Жрец" && e.conc) && both.log.some((e) => e.side === "B" && e.name === "Тактика стаи"), "помогают обе стороны", both.log.map((e) => e.name));
  eq(both.log.filter((e) => e.by === "Жрец" && e.conc).length, 1, "у жреца одна концентрация: благословение или щит веры");
  ok(both.factor > 0.4 && both.factor < 2.5 && Math.abs(both.factor - both.parts.foeDamage * both.parts.foeHp / (both.parts.partyDamage * both.parts.partyHp)) < 1e-9, "множитель — из четырёх частей", both.factor);
}

// ---- Лагеря VS: за кого отряд, столкновение и обратно
{
  eq([standOf({}), standOf({ stand: "foe" }), standOf({ stand: "none" }), standOf({ stand: "x" }), standOf(null)], ["ally", "foe", "none", "ally", "ally"], "за кого отряд: по умолчанию за «Других»");
  const F = [{ uuid: "a", qty: 2 }, { uuid: "b", qty: 1, side: "ally", solo: true }, { uuid: "a", qty: 3, side: "ally" }, { uuid: "c", qty: 1, side: "foe", solo: true }, { uuid: "z", qty: 0 }];
  eq(F.map((f) => isHostile(f, "ally")), [true, false, false, true, true], "отряд за «Других»: враги — «Одни»");
  eq(F.map((f) => isHostile(f, "foe")), [false, true, true, false, false], "отряд за «Одних»: враги — «Другие»");
  ok(F.every((f) => isHostile(f, "none")), "отряд ни за кого: враги все");
  eq(uniqueKeys(F.slice(0, 3)), ["a", "b", "a+"], "один вид в обоих лагерях — разные ключи");
  eq(packSides(F, "ally"), { members: [{ uuid: "a", qty: 2 }, { uuid: "c", qty: 1 }], allies: [{ uuid: "b", qty: 1, solo: true }, { uuid: "a", qty: 3, solo: false }], second: [], solo: ["c"] }, "столкновение: участники — враги, кто за отряд — отдельно");
  eq(packSides(F, "none").members, [{ uuid: "a", qty: 5 }, { uuid: "b", qty: 1 }, { uuid: "c", qty: 1 }], "отряд ни за кого: участники — оба лагеря, один вид одной строкой");
  const norm = (list) => list.map((f) => `${f.uuid}|${f.qty}|${campOf(f)}|${!!f.solo}`).sort();
  for (const stand of ["ally", "foe", "none"]) {
    const p = packSides(F, stand);
    const back = unpackSides(p.members, { stand, allies: p.allies, second: p.second, solo: p.solo });
    eq([back.stand, norm(back.list)], [stand, norm(F.filter((f) => f.qty > 0))], `в столкновение и обратно, отряд: ${stand}`);
  }
  eq(unpackSides([{ uuid: "a", qty: 2 }], { allies: [{ uuid: "b", qty: 1 }], solo: ["a"] }),
    { stand: "ally", list: [{ uuid: "a", qty: 2, side: "foe", solo: true }, { uuid: "b", qty: 1, side: "ally", solo: false }] }, "старое столкновение без отметки: отряд за «Других»");
  const cut = packSides(F, "none");
  eq(norm(unpackSides([{ uuid: "a", qty: 2 }, { uuid: "c", qty: 1 }], { stand: "none", second: cut.second, solo: cut.solo }).list), ["a|2|ally|false", "c|1|foe|true"], "ГМ убавил участников на листе — лишнего не придумываем");
  eq(cut.second.map((s) => [s.uuid, !!s.only]), [["b", true], ["a", false]], "only — у вида, которого нет в первом лагере");
  // Один вид дважды в одном лагере — в столкновении одна строка, и обратно никто не меняет лагерь
  const tw = packSides([{ uuid: "x", qty: 3, side: "ally", solo: true }, { uuid: "x", qty: 2, side: "ally" }, { uuid: "o", qty: 1 }], "none");
  eq(tw.second, [{ uuid: "x", qty: 5, solo: true, only: true }], "две строки одного вида в лагере — одна запись");
  eq(norm(unpackSides(tw.members, { stand: "none", second: tw.second, solo: tw.solo }).list), ["o|1|foe|false", "x|5|ally|true"], "…и при чтении все остаются во втором лагере");
  eq(norm(unpackSides([{ uuid: "x", qty: 5 }, { uuid: "o", qty: 1 }], { stand: "none", second: [{ uuid: "x", qty: 3, solo: true }, { uuid: "x", qty: 2, solo: false }], solo: [] }).list),
    ["o|1|foe|false", "x|5|ally|true"], "повтор вида в записи второго лагеря складывается");
  eq(packSides([{ uuid: "x", qty: 3, solo: true }, { uuid: "x", qty: 2 }], "ally"), { members: [{ uuid: "x", qty: 5 }], allies: [], second: [], solo: ["x"] }, "две строки одного вида у врагов — один участник");
  // ГМ прибавил на листе тех, кто стоит только во втором лагере
  const grow = packSides([{ uuid: "orc", qty: 4 }, { uuid: "elf", qty: 2, side: "ally" }], "none");
  eq(norm(unpackSides([{ uuid: "orc", qty: 4 }, { uuid: "elf", qty: 4 }], { stand: "none", second: grow.second, solo: grow.solo }).list), ["elf|4|ally|false", "orc|4|foe|false"], "ГМ прибавил существ второго лагеря — они в нём и остаются");
  eq(norm(unpackSides([{ uuid: "a", qty: 8 }], { stand: "none", second: [{ uuid: "a", qty: 3, solo: false }], solo: [] }).list), ["a|3|ally|false", "a|5|foe|false"], "вид в обоих лагерях: прибавка идёт к «Одним»");
}

/* --- Бой по ходам --- */
{
  const atk = (dice, flat, toHit, extra = {}) => ({ kind: "attack", toHit, damage: [{ dice, flat, types: ["slashing"] }], ...extra });
  const body = (hp, ac, saves = {}) => ({ hp, hpNow: hp, ac, saves, dr: [], di: [], dv: [] });
  const fb = (n) => ({ id: "fb", timing: "action", acts: [{ kind: "save", ability: "dex", dc: 14, onSave: "half", area: { type: "sphere", size: 20 }, damage: [{ dice: 28, flat: 0, types: ["fire"] }] }], pool: { key: "slot.spell3", n } });
  const fighter = { items: [{ id: "ls", timing: "action", weapon: true, acts: [atk(4.5, 4, 7)] }], multi: { routines: [[{ count: 2, items: ["ls"] }]] }, legendary: 0 };
  const rogue = { items: [{ id: "ss", timing: "action", weapon: true, acts: [atk(3.5, 4, 7)] }], multi: null, legendary: 0, once: [{ damage: [{ dice: 10.5, flat: 0, types: [] }] }] };
  const wizard = (n = 2) => ({ items: [{ id: "bolt", timing: "action", acts: [atk(11, 0, 7)] }, fb(n)], multi: null, legendary: 0 });
  const pc = (key, enemy, hp, ac) => ({ key, name: key, side: "A", pc: true, qty: 1, hp, max: hp, enemy, body: body(hp, ac, { dex: 2, wis: 1, con: 2 }) });
  const heroes = (w = wizard()) => [pc("f", fighter, 44, 18), pc("r", rogue, 33, 15), pc("w", w, 27, 12)];
  const ogre = { items: [{ id: "gc", timing: "action", weapon: true, acts: [atk(13, 4, 6)] }], multi: null, legendary: 0 };
  const goblin = { items: [{ id: "sc", timing: "action", weapon: true, acts: [atk(3.5, 2, 4)] }], multi: null, legendary: 0 };
  const foe = (key, qty, enemy, hp, ac, extra = {}) => ({ key, name: key, side: "B", qty, hp, max: hp, enemy, body: body(hp, ac, { dex: 1, con: 3 }), ...extra });
  const sim = (units, o = {}) => simulate({ units, runs: 300, ...o });

  const s1 = sim([...heroes(), foe("o", 2, ogre, 59, 11)]);
  eq(sim([...heroes(), foe("o", 2, ogre, 59, 11)]), s1, "бой по ходам: один и тот же бой — один и тот же ответ");
  ok(s1.win + s1.lose + s1.stall > 0.999 && s1.rounds >= 1, "исходы складываются в целое", s1);
  const g1 = sim([...heroes(), foe("g", 1, goblin, 7, 15)]);
  ok(g1.win === 1 && g1.down === 0 && battleRating(g1).label === "low", "один гоблин против трёх героев — низкая", g1);
  eq(g1.slots, 0, "на почти безопасный бой ячейки не тратят");
  const huge = sim([...heroes(), foe("o", 8, ogre, 59, 11)]);
  ok(huge.lose > 0.9 && battleRating(huge).label === "extreme" && battleRating(huge, "2014").label === "deadly", "восемь огров — отряд проигрывает", huge);
  const d2 = battleRating(s1).danger, d3 = battleRating(sim([...heroes(), foe("o", 3, ogre, 59, 11)])).danger;
  ok(d3 > d2, "третий огр делает бой тяжелее", [d2, d3]);
  // Огненный шар накрывает нескольких: гоблины кончаются быстрее
  const many = [foe("g", 8, goblin, 12, 13)];
  const withFire = sim([...heroes(wizard(2)), ...many]), noFire = sim([...heroes(wizard(0)), ...many]);
  ok(withFire.rounds < noFire.rounds && withFire.lost < noFire.lost, "заклинание по площади бьёт нескольких", [withFire.rounds, noFire.rounds]);
  // Лечение отряда
  const healed = sim([...heroes(), foe("o", 2, ogre, 59, 11)], { heal: { A: 60 }, plannedRounds: 3 });
  ok(healed.lost < s1.lost && healed.down <= s1.down, "лечение сберегает хиты", [healed.lost, s1.lost]);
  // Лагеря при «ни за кого» бьют и друг друга
  const camps = sim([...heroes(), foe("o", 2, ogre, 59, 11, { camp: "foe" }), foe("o2", 2, ogre, 59, 11, { camp: "ally" })]);
  const block = sim([...heroes(), foe("o", 4, ogre, 59, 11)]);
  ok(camps.lost < block.lost, "два лагеря дерутся и между собой — отряду легче, чем против всех вместе", [camps.lost, block.lost]);
  // Союзник за отряд
  const helped = sim([...heroes(), { ...foe("o", 1, ogre, 59, 11), key: "friend", side: "A" }, foe("o", 2, ogre, 59, 11)]);
  ok(helped.lost < s1.lost, "союзник берёт часть ударов на себя", [helped.lost, s1.lost]);
  // Перезарядка: дыхание возвращается
  const breath = (recharge) => ({ items: [{ id: "bite", timing: "action", weapon: true, acts: [atk(5.5, 4, 6)] }, { id: "br", timing: "action", acts: [{ kind: "save", ability: "dex", dc: 13, onSave: "half", area: { type: "cone", size: 15 }, damage: [{ dice: 22, flat: 0, types: ["fire"] }] }], pool: { key: "br", n: 1, recharge } }], multi: null, legendary: 0 });
  const r0 = sim([...heroes(), foe("d", 1, breath(0), 75, 17)]), r1 = sim([...heroes(), foe("d", 1, breath(1 / 3), 75, 17)]);
  ok(r1.lost > r0.lost, "перезарядка 5–6 возвращает дыхание", [r1.lost, r0.lost]);
  eq(simulate({ units: heroes(), runs: 10 }), null, "врагов нет — считать нечего");
  // Ход по цели: удары складываются в то же ожидание, что и у прежнего расчёта
  const tgt = body(30, 15, { dex: 2 });
  const ogreItem = ogre.items[0], fbItem = fb(1);
  is(itemStrikes(ogreItem, tgt).expected, itemDamage(ogreItem, tgt).expected, "удары огра — то же ожидание", 1e-9);
  is(itemStrikes(fbItem, tgt).expected, itemDamage(fbItem, tgt).expected, "огненный шар — то же ожидание", 1e-9);
  const tm = turnMenu(fighter, tgt);
  is(tm.main[0].expected, enemyRound(fighter, tgt).expected, "связка мультиатаки — то же ожидание за ход", 1e-9);
  eq(areaTargets({ type: "sphere", size: 20 }, 6), 3, "шар 20 футов накрывает троих");
  // Шкала
  is(place(0.2, [0.2, 0.45, 0.7]), 1, "граница ступени — начало следующей");
  is(place(0.1, [0.2, 0.45, 0.7]), 0.5, "середина первой ступени");
  is(place(0.95, [0.2, 0.45, 0.7]), 4, "далеко за последней границей — потолок");
  const mixed = battleRating({ lost: 0.1, down: 0.6, lose: 0 });
  eq([mixed.label, mixed.by], ["high", "down"], "ступень — по худшему из трёх");
  eq(battleRating({ lost: 0.2, down: 0.97, lose: 0 }).label, "high", "кто-то падает почти всегда, но отряд побеждает — высокая, не выше");
  eq(battleRating({ lost: 0.1, down: 0.6, lose: 0 }, "2014").label, "deadly", "2014: смертельная начинается там, где высокая 2024");
  eq(battleRating({ lost: 0.03, down: 0, lose: 0 }, "2014").label, "trivial", "2014: почти даром — тривиальная");
  eq([targetBand("moderate"), targetBand("deadly", "2014").min], [{ min: 1, max: 2, aim: 1.5 }, 4], "окно подбора по шкале боя");

  // Площадь бьёт всех, кого накрыла: шар по трём болванам кончает бой за раунд
  const sure = (dice, extra = {}) => ({ kind: "save", ability: "dex", dc: 40, onSave: "none", damage: [{ dice, flat: 0, types: ["fire"] }], ...extra });
  // Болваны бьют ощутимо, иначе ячейки берегут
  const poke = { items: [{ id: "p", timing: "action", weapon: true, acts: [atk(0, 6, 40)] }], multi: null, legendary: 0 };
  const caster = (items, con = 20, hp = 120) => ({ key: "c", name: "c", side: "A", pc: true, qty: 1, hp, max: hp, enemy: { items, multi: null, legendary: 0 }, body: body(hp, 10, { con, dex: 0 }) });
  const dummies = (n = 3, hp = 25, enemy = poke) => foe("d", n, enemy, hp, 10, { body: body(hp, 10, { dex: -10 }) });
  const fireball = { id: "fb", timing: "action", acts: [sure(30, { area: { type: "sphere", size: 20 } })], pool: { key: "slot.spell3", n: 1 } };
  const one = sim([caster([fireball, { id: "a", timing: "action", weapon: true, acts: [atk(0, 1, 30)] }]), dummies()]);
  ok(one.win === 1 && one.rounds === 1, "огненный шар бьёт всех троих сразу", one);
  // Длящееся: «Призрачные стражи» — сотворение без удара, потом бьют сами каждый раунд, всех рядом
  const weak = { id: "a", timing: "action", weapon: true, acts: [atk(0, 1, 30)] };
  const guardians = (conc = true) => ({
    id: "sg", name: "sg", timing: "action", acts: [], pool: { key: "slot.spell3", n: 1 },
    persist: { mode: "auto", rounds: 10, conc, again: [{ id: "sg~0", timing: "auto", acts: [sure(10, { area: { type: "radius", size: 15 } })], pool: null }] }
  });
  const sg = sim([caster([guardians(), weak]), dummies()]);
  ok(sg.win === 1 && sg.rounds <= 3.01, "стражи бьют каждый раунд, пока держится концентрация", sg);
  eq(sg.slots, 1, "стражи — одна ячейка на весь бой");
  const oneShot = { ...guardians(), acts: guardians().persist.again[0].acts, persist: undefined };
  ok(sim([caster([oneShot, weak]), dummies()]).rounds > sg.rounds + 2, "разово то же заклинание кончает бой куда дольше");
  // Концентрация срывается от урона: слабый спасбросок Телосложения — стражи держатся хуже
  const biter = { items: [{ id: "b", timing: "action", weapon: true, acts: [atk(0, 15, 40)] }], multi: null, legendary: 0 };
  const held = sim([caster([guardians(), weak], 20, 300), dummies(3, 25, biter)]), broke = sim([caster([guardians(), weak], -5, 300), dummies(3, 25, biter)]);
  ok(broke.rounds > held.rounds, "сорванная концентрация затягивает бой", [broke.rounds, held.rounds]);
  // Концентрация уже занята содействием на другом заклинании — стражей не будет
  const busy = sim([{ ...caster([guardians(), weak]), conc: { share: 1, items: ["bless"] } }, dummies()]);
  ok(busy.rounds > sg.rounds + 2, "концентрация занята содействием — второе заклинание на ней не держат", busy.rounds);
  const same = sim([{ ...caster([guardians(), weak]), conc: { share: 1, items: ["sg"] } }, dummies()]);
  eq(same.rounds, sg.rounds, "содействие держит то же заклинание — бьёт и оно");
  // Повтор бонусным («Ведьмин снаряд»): первый удар действием, дальше бонусным, ячейка одна
  const bolt = {
    id: "wb", name: "wb", timing: "action", acts: [atk(0, 12, 30, { spell: true })], pool: { key: "slot.spell1", n: 1 },
    persist: { mode: "bonus", rounds: 10, conc: true, again: [{ id: "wb~0", timing: "bonus", acts: [{ kind: "damage", damage: [{ dice: 0, flat: 6, types: ["lightning"] }] }], pool: null }] }
  };
  const wb = sim([caster([bolt, weak]), dummies(1, 40, biter)]);
  ok(wb.win === 1 && wb.rounds <= 6.01 && wb.slots === 1, "снаряд бьёт бонусным каждый ход за одну ячейку", wb);
  // Сотворение бонусным, удар действием тем же ходом («Огненный клинок»)
  const blade = {
    id: "fbl", name: "fbl", timing: "bonus", acts: [], pool: { key: "slot.spell2", n: 1 },
    persist: { mode: "action", rounds: 100, conc: true, again: [{ id: "fbl~0", timing: "action", acts: [atk(0, 10, 30, { spell: true })], pool: null }] }
  };
  const fbl = sim([caster([blade, weak]), dummies(1, 20, biter)]);
  ok(fbl.win === 1 && fbl.rounds < 2.5, "клинок призывают бонусным и бьют им тем же ходом", fbl);
  // Призыв: существо встаёт на сторону заклинателя, бьёт само и принимает удары
  const fey = (conc = true, n = 1, hit = 10) => ({
    id: "sf", name: "sf", timing: "action", acts: [], pool: { key: "slot.spell3", n },
    persist: { mode: "summon", rounds: 600, conc, again: [] },
    summon: { key: "sf@3", name: "fey", count: 1, enemy: { items: [{ id: "sw", timing: "action", weapon: true, acts: [atk(0, hit, 30)] }], multi: null, legendary: 0 }, body: body(40, 15, { con: 2 }) }
  });
  const tm3 = turnMenu({ items: [fey(), weak], multi: null, legendary: 0 }, tgt);
  ok(tm3.main.some((o) => o.summon?.name === "fey"), "призыв — вариант хода", tm3.main.length);
  const alone = sim([caster([weak]), dummies(1, 30, biter)]), withFey = sim([caster([fey(), weak]), dummies(1, 30, biter)]);
  ok(withFey.win > 0.7 && alone.win === 0 && withFey.lost < alone.lost, "призванный бьёт и принимает удары на себя", [withFey.win, alone.win, withFey.lost, alone.lost]);
  eq(withFey.used.map((x) => [x.name, x.n]), [["sf", 1]], "призыв — одно сотворение за бой");
  ok(withFey.fell.length === 1 && !withFey.fell.some((f) => f.name === "fey"), "призванный не идёт в сводку отряда", withFey.fell);
  // Сорванная концентрация — призванный исчезает
  const feyHeld = sim([caster([fey(true, 1, 30), weak], 20, 300), dummies(3, 40, biter)]), feyBroke = sim([caster([fey(true, 1, 30), weak], -5, 300), dummies(3, 40, biter)]);
  ok(feyBroke.win < feyHeld.win - 0.3, "концентрация сорвана — призванного нет", [feyBroke.win, feyHeld.win]);
  // Меню хода: у площадного удара есть предмет, у длящегося — повторы по цели
  const tm2 = turnMenu({ items: [fireball, guardians()], multi: null, legendary: 0 }, tgt);
  ok(tm2.main.every((o) => o.item) && tm2.main.find((o) => o.persist)?.persist.again[0].s.expected > 0, "варианты хода знают свой предмет и повторы", tm2.main.length);
  // Нечем атаковать: пустой лист, кончились ячейки, только реакция или безвредное умение
  const kit = (...items) => ({ items, multi: null, legendary: 0 });
  const spent = (i) => ({ ...i, pool: { ...i.pool, n: 0 } });
  eq([noAttacks(null), noAttacks(kit()), noAttacks(kit(spent(fireball), spent(guardians()), spent(fey())))], [true, true, true], "пустой лист и маг без ячеек — нечем атаковать");
  eq([noAttacks(kit({ ...weak, timing: "reaction" })), noAttacks(kit({ ...weak, timing: "other" })), noAttacks(kit({ ...weak, acts: [] }))], [true, true, true], "реакция, довесок и умение без урона — не атака за ход");
  eq([kit(weak), kit(spent(fireball), weak), kit(fireball), kit(guardians()), kit(fey()), kit({ ...weak, timing: "bonus" }), { ...kit({ ...weak, timing: "legendary" }), legendary: 3 }].map(noAttacks), Array(7).fill(false), "оружие, заклинание, длящееся, призыв, бонусное и легендарное — есть чем");
  ok(sim([caster([spent(fireball)]), dummies(1, 10, biter)]).win === 0, "бой согласен: без ударов победы нет");
  // Контроль поштучно: удержание, сон, изгнание
  const ctl = (extra = {}) => ({
    id: "hp", item: "hp", name: "hp", timing: "action", slot: 2, pool: null, conc: true, spell: true, save: { ability: "wis", dc: 40 }, toHit: null,
    count: 1, only: null, statuses: ["paralyzed"], rounds: 10, repeat: true, wake: false, gone: false,
    patch: { grantAdv: 1, critMelee: 1, saveAuto: { str: 1, dex: 1 } }, ...extra
  });
  const sword = { id: "sw", timing: "action", weapon: true, acts: [atk(0, 8, 30)] };
  const ctlCaster = (c, con = 20, slots = { 2: 1 }, weapon = sword) => ({ ...caster([weapon], con, 120), controls: c ? [c] : [], slots });
  const free1 = sim([ctlCaster(null), dummies(1, 40, biter)]), hold1 = sim([ctlCaster(ctl()), dummies(1, 40, biter)]);
  ok(hold1.lost < free1.lost / 3 && hold1.win === 1, "удержанный враг не бьёт, по нему — криты", [hold1.lost, free1.lost]);
  eq(hold1.used.map((x) => [x.name, x.n]), [["hp", 1]], "удержание — одна ячейка, держится концентрацией");
  eq(sim([ctlCaster(ctl(), 20, {}), dummies(1, 40, biter)]).used, [], "без ячейки удержания нет");
  const immune = sim([ctlCaster(ctl()), { ...dummies(1, 40, biter), body: { ...body(40, 10, { dex: -10 }), ci: ["paralyzed"] } }]);
  eq(immune.used, [], "на невосприимчивого не тратят");
  const legend = sim([ctlCaster(ctl()), { ...dummies(1, 40, biter), body: { ...body(40, 10, { dex: -10 }), legRes: 3 } }]);
  ok(legend.lost > hold1.lost * 2, "легендарная устойчивость сбрасывает удержание", [legend.lost, hold1.lost]);
  // Повторный спасбросок в конце хода: каждый четвёртый спасается — держится заметно меньше
  const half = sim([ctlCaster(ctl({ save: { ability: "wis", dc: 16 } })), dummies(1, 40, biter)]);
  ok(half.lost > hold1.lost && half.lost < free1.lost, "повторный спасбросок освобождает", [hold1.lost, half.lost, free1.lost]);
  // Сорванная концентрация отпускает удержанного: второй враг бьёт заклинателя
  const two = (con) => sim([ctlCaster(ctl(), con), dummies(2, 40, biter)]);
  ok(two(-5).lost > two(20).lost, "концентрация сорвана — удержанный свободен", [two(-5).lost, two(20).lost]);
  // Сон: всех сразу, но урон будит — отряд сперва бьёт неспящих, а спящий без пробуждения держится дольше
  const sleep = (wake) => ctl({ id: "sl", item: "sl", name: "sl", conc: false, repeat: false, wake, count: Infinity, rounds: 10, statuses: ["unconscious"] });
  const heavy = { id: "sw", timing: "action", weapon: true, acts: [atk(0, 15, 30)] };
  const s3 = sim([ctlCaster(sleep(true), 20, { 2: 1 }, heavy), dummies(3, 60, biter)]), deep = sim([ctlCaster(sleep(false), 20, { 2: 1 }, heavy), dummies(3, 60, biter)]);
  const awake3 = sim([ctlCaster(null, 20, { 2: 1 }, heavy), dummies(3, 60, biter)]);
  ok(s3.lost < awake3.lost && deep.lost < s3.lost, "сон выключает всех, урон будит", [deep.lost, s3.lost, awake3.lost]);
  // Изгнание: цели нет на поле, но победой это не считается — заклинание кончится, и она вернётся
  const banish = ctl({ id: "bn", item: "bn", name: "bn", save: { ability: "cha", dc: 40 }, repeat: false, gone: true, statuses: ["incapacitated"] });
  const ban = sim([ctlCaster(banish), dummies(1, 40, biter)]);
  ok(ban.rounds > 10 && ban.win > 0.9, "изгнанный возвращается, когда заклинание кончается", ban);
  const ban2 = sim([ctlCaster(banish), dummies(2, 40, biter)]), free2 = sim([ctlCaster(null), dummies(2, 40, biter)]);
  ok(ban2.lost < free2.lost, "изгнание одного из двух облегчает бой", [ban2.lost, free2.lost]);
}

/* --- Довески только по одному виду существ --- */
{
  const lim = (o) => creatureLimit(o);
  // Молот грома [Hammer of Thunderbolts] у Раисы: имя активности, урон 999 и описание по ссылке
  const hammerText = `<p>При попадании цель и каждое существо в пределах 30 футов должны пройти испытание Выносливости со СЛ 17.</p><p>Пока вы носите @UUID[Compendium.x.Item.y]{Пояс силы великана}, вы получаете пользу.</p><ul><li><p><strong>Погибель великана.</strong> Если при броске атаки этим оружием по Великану на d20 выпало 20, существо должно пройти испытание Выносливости со СЛ 17, при провале он умрёт.</p></li><li><p><strong>Мощь великанов.</strong> Ваше Значение Силы увеличивается на 4.</p></li></ul>`;
  eq(lim({ name: "Погибель великана", formulas: ["999"], description: hammerText }), { in: ["giant"] }, "молот грома — только по великанам");
  eq(lim({ name: "Погибель великана", formulas: ["999"] }), { in: ["giant"] }, "молот грома без описания — по имени");
  eq(lim({ name: "Giants' Bane (On Crit)", formulas: ["d+1000"] }), { in: ["giant"] }, "молот грома по-английски");
  // Имя ни о чём не говорит — вид под заголовком в описании
  eq(lim({ name: "Смерть", formulas: ["999"], description: hammerText.replace("Погибель великана.", "Смерть.") }), { in: ["giant"] }, "вид — из абзаца с тем же заголовком");
  eq(lim({ name: "Гибель", formulas: ["999"], description: hammerText }), { in: ["giant"] }, "999 — из предложения, где цель умирает");
  eq(lim({ name: "Гибель", formulas: ["2d6"], description: hammerText }), null, "обычный урон к этому предложению не привязан");
  // Поля самой активности
  eq(lim({ name: "Урон", condition: "Если вы попадаете по Исчадию или Нежити" }).in, ["fiend", "undead"], "условие активности");
  eq(lim({ name: "Урон", special: "Not construct or undead" }), { not: ["construct", "undead"] }, "особая цель: все, кроме");
  eq(lim({ name: "Урон", special: "Нежить (или согласное существо, не являющееся Нежитью)" }), { in: ["undead"] }, "особая цель: нежить");
  eq(lim({ name: "Урон", code: ['["undead", "fiend"].includes(target.raceOrType)'] }).in, ["fiend", "undead"], "условие Midi-QOL");
  eq(lim({ name: "Урон", code: ['!["undead"].includes(target.raceOrType)'] }), { not: ["undead"] }, "условие Midi-QOL с отрицанием");
  // Имена: оба перевода и английский
  eq(lim({ name: "Урон по Бестиям и Нежити" }).in, ["fiend", "undead"], "«Бестия» у AG — исчадие");
  eq(lim({ name: "Дополнительный урон метанием по конструкциям, элементалям и великанам" }).in, ["construct", "elemental", "giant"], "перечень видов");
  eq(["Damage vs Dragon", "Giant", "Fiend or undead"].map((name) => lim({ name })?.in.join()), ["dragon", "giant", "fiend,undead"], "английские имена");
  // Только описание: по предложению с той же формулой, и только по своей половине
  const thrower = "<p>Когда вы попадаете этим оружием, оно наносит дополнительно [[/damage 1d8 force]] или, если цель — Великан, [[/damage 2d8 force]].</p>";
  eq(lim({ name: "Дополнительный урон", formulas: ["2d8"], description: thrower }), { in: ["giant"] }, "2d8 — по великану");
  eq(lim({ name: "Дополнительный урон", formulas: ["1d8"], description: thrower }), null, "1d8 — по любому");
  eq(lim({ name: "Damage", formulas: ["2d6"], description: "<p>When you hit a fiend or an undead with this weapon, it takes an extra 2d6 radiant damage.</p>" }).in, ["fiend", "undead"], "английское описание");
  // Обычные довески: слово-вид рядом, но не о цели
  const free = [
    { name: "Яд", formulas: ["2d6"], description: "<p>Цель получает дополнительно 2d6 урона ядом.</p>" },
    { name: "Poison Save", condition: "When a creature is hit by this attack.", formulas: ["3d6"] },
    { name: "Урон при разбеге", formulas: ["2d6"], description: "<p>Если чудовище переместилось хотя бы на 20 футов, цель получает дополнительно 2d6 урона.</p>" },
    { name: "Дыхание дракона", formulas: ["2d6"], description: "<p>Меч вспыхивает и наносит дополнительно 2d6 урона огнём.</p>" },
    { name: "Доп. урон", special: "Испуганное", formulas: ["1d10"], description: "<p>Оружие говорит на языке великанов и драконов. Испуганное существо получает 1d10 урона.</p>" },
    { name: "Доп. урон при разбеге", code: ["target.traits.sizeNumeric <= 3"], formulas: ["2d6"] }
  ];
  eq(free.map(lim), free.map(() => null), "обычные довески не трогаем");
  // Условие есть, а кого — не сказано
  eq([lim({ name: "Damage vs Sworn Enemy" }), lim({ name: "Урон", code: ["target.raceOrType === chosen"] })], [{ in: [] }, { in: [] }], "условие не прочиталось");
  eq([suits(null, ""), suits({ in: ["giant"] }, "Giant"), suits({ in: ["giant"] }, "humanoid"), suits({ in: ["giant"] }, ""), suits({ not: ["undead"] }, "undead"), suits({ not: ["undead"] }, "beast"), suits({ not: ["undead"] }, ""), suits({ in: [] }, "giant")],
    [true, true, false, false, false, true, false, false], "подходит ли цель");

  // Удар: молот 7+5, шанс 0,65; довесок 999, Тел Сл 17, бонус +0 — проваливает 80 %
  const mace = (only) => ({ id: "h", timing: "action", weapon: true, acts: [atk(7, 5, 7), { kind: "save", dc: 17, ability: "con", onSave: "none", rider: true, damage: [{ dice: 0, flat: 999, types: ["force"] }], ...(only ? { only } : {}) }] });
  const foe = (creature) => ({ hp: 120, ac: 15, saves: { con: 0 }, dr: [], di: [], dv: [], creature });
  const giants = { in: ["giant"] }, clean = itemDamage({ acts: [atk(7, 5, 7)] }, foe("fiend"));
  is(itemDamage(mace(giants), foe("fiend")).expected, clean.expected, "по исчадию довеска нет");
  is(itemDamage(mace(giants), foe("fiend")).full, 12, "по исчадию нет и во «всё попало»");
  is(itemDamage(mace(giants), foe("giant")).expected, clean.expected + 0.65 * 999 * 0.8, "по великану довесок есть");
  is(itemDamage(mace(giants), foe("")).expected, clean.expected, "вид цели неизвестен — довеска нет");
  is(itemDamage(mace(null), foe("fiend")).expected, clean.expected + 0.65 * 999 * 0.8, "обычный довесок — по любому");
  is(itemStrikes(mace(giants), foe("fiend")).expected, clean.expected, "бой по ходам: по исчадию довеска нет");
  is(itemStrikes(mace(giants), foe("giant")).expected, clean.expected + 0.65 * 999 * 0.8, "бой по ходам: по великану есть");
  // Вторая атака «по великану» (Убийца великанов) не вытесняет обычную
  const slayer = { acts: [atk(7, 5, 7), { ...atk(14, 5, 7), only: giants }] };
  is(itemDamage(slayer, foe("beast")).expected, clean.expected, "атака «по великану» — не по зверю");
  is(itemDamage(slayer, foe("giant")).expected, itemDamage({ acts: [atk(14, 5, 7)] }, foe("giant")).expected, "атака «по великану» — по великану");
  // Весь бой: с исчадием — как без довеска, с великаном — короче
  const fight = (creature, only, bare = false) => {
    const h = mace(only);
    if (bare) h.acts.pop();
    const pc = { key: "r", name: "r", side: "A", pc: true, qty: 1, hp: 80, max: 80, enemy: { items: [h], multi: null, legendary: 0 }, body: { ...foe("humanoid"), hp: 80 } };
    const boss = { key: "b", name: "b", side: "B", qty: 1, hp: 120, max: 120, enemy: { items: [{ id: "c", timing: "action", weapon: true, acts: [atk(7, 4, 6)] }], multi: null, legendary: 0 }, body: foe(creature) };
    return simulate({ units: [pc, boss], runs: 200, seed: 7 });
  };
  const plainFight = fight("fiend", null, true), fiend = fight("fiend", giants), giant = fight("giant", giants);
  eq([fiend.rounds, fiend.lost], [plainFight.rounds, plainFight.lost], "бой с исчадием — как без довеска");
  ok(giant.rounds < fiend.rounds / 2, "бой с великаном — короче", [giant.rounds, fiend.rounds]);
  // Содействие не теряет вид цели
  const plan = planSupport({
    A: [{ key: "r", name: "r", qty: 1, pc: true, hp: 80, enemy: { items: [mace(giants)], multi: null, legendary: 0 }, body: foe("humanoid"), support: [], traits: [], slots: {}, abil: {}, prof: 4, type: "humanoid", has: [] }],
    B: [{ key: "b", name: "b", qty: 1, hp: 120, enemy: { items: [{ id: "c", timing: "action", acts: [atk(7, 4, 6)] }], multi: null, legendary: 0 }, body: foe("giant"), support: [], traits: [], slots: {}, abil: {}, prof: 4, type: "giant", has: [] }]
  });
  const A1 = plan.state("A", "r", "w"), B1 = plan.state("B", "b", "w");
  eq([B1.body.creature, A1.enemy.items[0].acts[1].only], ["giant", giants], "содействие сохраняет вид цели и условие");
}

/* --- Довески только при 20 на кубике --- */
{
  const yes = [
    { name: "Погибель великана", formulas: ["999"], description: "<p>Если при броске атаки по Великану на d20 выпало 20, существо должно пройти испытание, при провале он умрёт.</p>" },
    { name: "Giants' Bane (On Crit)" }, { name: "Natural 20 Damage" }, { name: "Урон: крит" },
    { name: "Урон", condition: "When you roll a 20 on an attack roll made with this weapon" },
    { name: "Кража жизни", formulas: ["100"], description: "<p><strong>Кража жизни.</strong> Если при броске атаки на [[/r d20]] выпадает 20, оно должно пройти испытание. При провале оружие отделяет его жизненную силу.</p>" },
    { name: "Похищение жизни", formulas: ["100"], description: "<p>Когда вы выбрасываете «20» на [[/r d20]], существо должно преуспеть в спасброске, иначе мгновенно умирает.</p>" },
    { name: "Лезвие палача", formulas: ["3d6"], description: "<p>При Критическом ударе топор наносит дополнительно [[/damage 3d6 fire]].</p>" },
    { formulas: ["6d8"], description: "<p>When you roll a 20 on the attack roll, you cut off one of the creature's heads. Such a creature instead takes an extra 6d8 slashing damage from the hit.</p>" }
  ];
  eq(yes.map(onlyOnTwenty), yes.map(() => true), "только при 20");
  const no = [
    { name: "Яд", condition: "When a creature is hit by this attack.", formulas: ["3d6"] },
    { name: "Дополнительный урон по нежити", formulas: ["2d10"], description: "<p>Он наносит Критический удар при результате 19 или 20 на [[/r d20]] и наносит Нежити дополнительно [[/damage 2d10 slashing]].</p>" },
    { name: "Урон при разбеге", condition: "Если кабан переместился не менее, чем на 20 фт.", formulas: ["1d6"], description: "<p>If it moved on 20 feet, extra 1d6.</p>" },
    { name: "Power Strike", formulas: ["1d6"], description: "<p>The staff has 20 charges.</p><p>When you hit, extra 1d6 force damage.</p><p>On a 20, the staff regains 1d8 + 2 charges.</p>" },
    { name: "Огонь", formulas: ["1d6"], description: "<p>Если выпало 20, цель горит. Когда вы попадаете, цель получает 1d6 урона огнём.</p>" }
  ];
  eq(no.map(onlyOnTwenty), no.map(() => false), "на каждом попадании");

  // Молот 7+5, шанс 0,65, двадцатка 0,05; Тел +0 против Сл 17 — провал 0,8
  const hammer = (extra) => ({ id: "h", timing: "action", weapon: true, acts: [atk(7, 5, 7), { kind: "save", dc: 17, ability: "con", onSave: "none", rider: true, damage: [{ dice: 0, flat: 999, types: ["force"] }], ...extra }] });
  const giant = { hp: 120, ac: 15, saves: { con: 0 }, dr: [], di: [], dv: [], creature: "giant" };
  const only = { in: ["giant"] }, base = itemDamage({ acts: [atk(7, 5, 7)] }, giant).expected;
  // 0,05 × 0,8 × 120 хитов: убить дважды нельзя
  is(itemDamage(hammer({ only, n20: true }), giant).expected, base + 4.8, "смерть при 20 — по хитам цели");
  is(itemDamage(hammer({ only, n20: true }), giant).full, 12, "«всё попало» — без двадцатки");
  is(itemStrikes(hammer({ only, n20: true }), giant).expected, base + 4.8, "бой по ходам: то же ожидание");
  is(itemStrikes(hammer({ only, n20: true }), giant).hit, itemStrikes({ acts: [atk(7, 5, 7)] }, giant).hit, "обычный удар тяжелее не стал");
  eq(itemStrikes(hammer({ only, n20: true }), { ...giant, creature: "beast" }).rare, undefined, "по зверю двадцатка ничего не даёт");
  // С преимуществом двадцатка чаще: 1 − 0,95² = 0,0975
  const adv = hammer({ only, n20: true }), plainAdv = { acts: [{ ...atk(7, 5, 7), adv: 1 }] };
  adv.acts[0] = plainAdv.acts[0];
  is(itemDamage(adv, giant).expected, itemDamage(plainAdv, giant).expected + 0.0975 * 0.8 * 120, "преимущество удваивает шанс");
  // Обычный урон при 20: 0,05 × 14; половина при успехе: 0,05 × 14 × (0,8 + 0,1)
  const extra = (o) => ({ acts: [atk(7, 5, 7), { rider: true, n20: true, damage: [{ dice: 14, flat: 0, types: ["slashing"] }], ...o }] });
  is(itemDamage(extra({ kind: "damage" }), giant).expected, base + 0.7, "добавка при 20");
  is(itemDamage(extra({ kind: "save", dc: 17, ability: "con", onSave: "half" }), giant).expected, base + 0.63, "добавка при 20 с половиной");

  // Весь бой: доля побед одним ударом — шанс двадцатки с провалом, 0,04 (враг без ответа, один раунд хитов)
  const fight = (item, hp = 1000) => simulate({
    units: [{ key: "r", name: "r", side: "A", pc: true, qty: 1, hp: 80, max: 80, enemy: { items: [item], multi: null, legendary: 0 }, body: { ...giant, creature: "humanoid", hp: 80 } },
      { key: "b", name: "b", side: "B", qty: 1, hp, max: hp, enemy: { items: [{ id: "c", timing: "action", weapon: true, acts: [atk(0, 1, 0)] }], multi: null, legendary: 0 }, body: { ...giant, hp } }], runs: 4000, seed: 11
  });
  // За 20 раундов хотя бы одна удачная двадцатка: 1 − 0,96²⁰ = 0,558; обычными ударами 1000 хитов не снять
  is(fight(hammer({ only, n20: true }), 990).win, 1 - 0.96 ** 20, "бой: смерть выпадает со своим шансом", 0.03);
  is(fight({ ...hammer({}), acts: [atk(7, 5, 7)] }, 990).win, 0, "без двадцатки столько хитов не снять");
}

console.log(`Пройдено ${passed}, провалов ${failed}`);
process.exit(failed ? 1 : 0);
