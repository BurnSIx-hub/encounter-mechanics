/** Проверка считающего ядра без Foundry: node tools/selftest.mjs. Ответы посчитаны руками. */
import { partyThresholds, rate, xpForCr, multiplier2014, targetWindow, BUDGET_2024, TARGETS } from "../scripts/core/difficulty.mjs";
import { readiness, partyReadiness, blendWeights } from "../scripts/core/readiness.mjs";
import { mergeTuning, CLASS_WEIGHTS, CLASS_DIE, DIE_WEIGHTS, PROGRESSION_WEIGHTS } from "../scripts/core/defaults.mjs";
import { averageFormula, parseMultiattack, hitChance, saveChance, activityDamage, itemDamage, enemyRound, oneShotCheck, projectileCount, enemySustained, allyShare } from "../scripts/core/damage.mjs";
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

console.log(`Пройдено ${passed}, провалов ${failed}`);
process.exit(failed ? 1 : 0);
