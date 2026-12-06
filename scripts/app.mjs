/**
 * Окно «🔥 Encounter Mechanics» (ApplicationV2).
 * Вкладки: «Бой» (отряд слева, враги справа, вердикт сверху, подбор полкой внизу), «Содействие», «Библиотеки и фильтры», «Веса готовности», «Скопление тел».
 * VS: справа два лагеря лицом к лицу — «Одни» (side "foe") и «Другие» (side "ally"); отряд встаёт за любой или ни за кого (draft.stand).
 */

import {
  MODULE_ID, setting, selectedToken, defaultBodyActorName, getHp, getBossData, bodyTokensForBoss, ensureBoss, recalculateBossHp,
  shedBodies, spawnBodies, advanceAllBodies, returnAdjacentBodies, rollShedCount, createDefaultBodyActor,
  resetBoss, setRefresh
} from "./body-cluster.mjs";
import { BUDGET_2024, LABELS, partyThresholds, rate, TARGETS } from "./core/difficulty.mjs";
import { readiness, partyReadiness, classWeights } from "./core/readiness.mjs";
import { CLASS_WEIGHTS, CLASS_DIE, PROGRESSION_WEIGHTS, CONDITION_FACTORS, DEFAULT_TUNING } from "./core/defaults.mjs";
import { oneShotCheck, allyShare, feudShare, FIGHT_ROUNDS } from "./core/damage.mjs";
import { planSupport } from "./core/support.mjs";
import { simulate, battleRating, targetBand, MAX_ROUNDS } from "./core/battle.mjs";
import { campOf, standOf, isHostile, uniqueKeys } from "./core/sides.mjs";
import { filterEntries } from "./core/library.mjs";
import { buildVariants, buildVsVariants, replacementFor, COMPOSITIONS } from "./core/builder.mjs";
import { splitName } from "./core/names.mjs";
import { snapshotPC, snapshotFighter, pcTarget, entryFromActor, NO_IMAGE } from "./snapshot.mjs";
import { Bestiary } from "./bestiary.mjs";
import { saveEncounter, placeEncounter, readEncounter, autoName } from "./encounter.mjs";
import * as Store from "./store.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const loc = (k) => game.i18n.localize(`${MODULE_ID}.${k}`);
const fmt = (k, d) => game.i18n.format(`${MODULE_ID}.${k}`, d);
const num = (v, digits = 0) => Number(v).toLocaleString(game.i18n.lang, { maximumFractionDigits: digits });
const pct = (v) => Math.round(v * 100);
const crText = (cr) => ({ 0.125: "1/8", 0.25: "1/4", 0.5: "1/2" }[cr] ?? String(cr ?? "—"));
const WEIGHT_KEYS = ["hp", "hd", "slots", "res"];
const toneOf = (v) => (v >= 75 ? "good" : v >= 40 ? "mid" : v > 0 ? "low" : "zero");
const share = (v, of) => Math.max(0, Math.min(100, v / of * 100));
/** «+12 %» / «−8 %»; меньше полпроцента — пусто */
const delta = (ratio) => (Math.abs(ratio - 1) < 0.005 ? "" : `${ratio > 1 ? "+" : "−"}${Math.abs(Math.round((ratio - 1) * 100))} %`);

/** Метка свежести листа: поменялся он, его вещь или эффект — снимок читаем заново */
function stampOf(actor) {
  let t = actor._stats?.modifiedTime ?? 0;
  for (const i of actor.items) t = Math.max(t, i._stats?.modifiedTime ?? 0);
  for (const e of actor.effects) t = Math.max(t, e._stats?.modifiedTime ?? 0);
  return `${t}|${actor.items.size}|${actor.effects.size}|${actor.statuses?.size ?? 0}`;
}

/** То же для существа мира по uuid; у существ из библиотек лист не меняется */
function worldStamp(uuid) {
  if (uuid.startsWith("Compendium.")) return 0;
  const actor = fromUuidSync(uuid);
  return actor?.items ? stampOf(actor) : 0;
}

export class EncounterMechanicsApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static #instance = null;

  static DEFAULT_OPTIONS = {
    id: "encounter-mechanics-app",
    classes: ["em-window"],
    window: { title: "encounter-mechanics.App.Title", icon: "fa-solid fa-dice-d20", resizable: true },
    position: { width: 1480, height: 1040 },
    actions: {
      openTab: EncounterMechanicsApp.#onTab,
      useGroup: EncounterMechanicsApp.#onUseGroup,
      removePC: EncounterMechanicsApp.#onRemovePC,
      openActor: EncounterMechanicsApp.#onOpenActor,
      set: EncounterMechanicsApp.#onSet,
      foeQty: EncounterMechanicsApp.#onFoeQty,
      foeLock: EncounterMechanicsApp.#onFoeLock,
      foeSolo: EncounterMechanicsApp.#onFoeSolo,
      foeReplace: EncounterMechanicsApp.#onFoeReplace,
      foeRemove: EncounterMechanicsApp.#onFoeRemove,
      swapSide: EncounterMechanicsApp.#onSwapSide,
      stand: EncounterMechanicsApp.#onStand,
      ban: EncounterMechanicsApp.#onBan,
      unban: EncounterMechanicsApp.#onUnban,
      clearFoes: EncounterMechanicsApp.#onClearFoes,
      build: EncounterMechanicsApp.#onBuild,
      take: EncounterMechanicsApp.#onTake,
      create: EncounterMechanicsApp.#onCreate,
      place: EncounterMechanicsApp.#onPlace,
      chip: EncounterMechanicsApp.#onChip,
      toggleLib: EncounterMechanicsApp.#onToggleLib,
      moveLib: EncounterMechanicsApp.#onMoveLib,
      reloadLib: EncounterMechanicsApp.#onReloadLib,
      resetFilters: EncounterMechanicsApp.#onResetFilters,
      resetTuning: EncounterMechanicsApp.#onResetTuning,
      boss: EncounterMechanicsApp.#onBoss
    }
  };

  static PARTS = {
    main: {
      template: `modules/${MODULE_ID}/templates/app.hbs`,
      scrollable: [".em-party", ".em-fight", ".em-cards", ".em-libs", ".em-filters", ".em-page"]
    }
  };

  #tab = "battle";
  #draft = null;
  #variants = null;
  #taken = -1;
  #outcome = null;
  #busy = false;
  #popOpen = false;
  #fighters = new Map();
  #planMemo = null;
  #battleMemo = null;
  #saveDraft = foundry.utils.debounce(() => Store.save("draft", this.#draft), 400);

  static open(tab) {
    if (!game.user.isGM) return null;
    if (game.system.id !== "dnd5e") {
      ui.notifications.warn(loc("Warnings.Dnd5eOnly"));
      return null;
    }
    const app = (this.#instance ??= new EncounterMechanicsApp());
    if (tab) app.#tab = tab;
    app.render({ force: true });
    return app;
  }

  static refresh = foundry.utils.debounce(() => {
    const app = EncounterMechanicsApp.#instance;
    if (app?.rendered && !app.minimized) app.render();
  }, 120);

  /** Поменялся персонаж отряда, его вещь или эффект */
  static onActorChanged(actor) {
    const app = EncounterMechanicsApp.#instance;
    if (!app?.rendered || !actor) return;
    const uuid = actor.uuid;
    if (app.draft.party.includes(uuid) || app.draft.foes.some((f) => f.uuid === uuid)) EncounterMechanicsApp.refresh();
  }

  static refreshBoss() {
    const app = EncounterMechanicsApp.#instance;
    if (app?.rendered && app.#tab === "boss") EncounterMechanicsApp.refresh();
  }

  get draft() {
    return (this.#draft ??= Store.load("draft"));
  }

  #touch({ render = true } = {}) {
    this.#saveDraft();
    if (render) return this.render();
  }

  /* ---------------------------------- Данные ---------------------------------- */

  async #party() {
    const tuning = Store.tuning();
    const docs = await Promise.all(this.draft.party.map((u) => fromUuid(u).catch(() => null)));
    const now = this.draft.basis !== "full";
    return Promise.all(docs.filter((a) => a?.type === "character").map(async (actor) => {
      const pc = snapshotPC(actor);
      return { ...pc, ready: readiness(pc, tuning), fighter: await this.#fighter(actor, now) };
    }));
  }

  /** Персонаж как боец: его удары и умения содействия. Лист не менялся — читаем из памяти */
  async #fighter(actor, now) {
    const stamp = `${now}|${stampOf(actor)}`;
    const hit = this.#fighters.get(actor.uuid);
    if (hit?.stamp === stamp) return hit.snap;
    let snap = null;
    try {
      snap = await snapshotFighter(actor, { now });
    } catch (err) {
      console.warn(`${MODULE_ID} | лист не разобран: ${actor.name}`, err);
    }
    this.#fighters.set(actor.uuid, { stamp, snap });
    return snap;
  }

  /**
   * Стороны боя для расчёта содействия: A — отряд и те, кто за него, B — враги.
   * foes, allies: [{uuid, key, camp, name, qty, enemy}] — снимки уже прочитаны.
   * Отряд ни за кого — оба лагеря в B, но каждый помогает только своим.
   */
  #units(party, foes, allies = [], basis = this.draft.basis) {
    const full = basis === "full";
    const tune = (snap, now) => ({
      support: (snap?.support ?? []).map((o) => (o.pool ? { ...o, pool: { key: o.pool.key, n: now ? o.pool.now ?? o.pool.n : o.pool.n } } : o)),
      traits: (snap?.traits ?? []).map((t) => (t.uses ? { ...t, uses: { key: t.uses.key, n: now ? t.uses.now : t.uses.n } } : t)),
      slots: (now ? snap?.slotsNow : snap?.slots) ?? {}, abil: snap?.abil ?? {}, prof: snap?.prof ?? 2, type: snap?.type ?? "", has: snap?.has ?? []
    });
    const A = party.map((p) => {
      const body = pcTarget(p, full);
      return { key: p.uuid, name: p.name, qty: 1, pc: true, hp: body.hp, enemy: p.fighter, body, ...tune(p.fighter, !full) };
    });
    const feud = this.#stand() === "none";
    const npc = (x, hp) => ({
      key: x.key ?? x.uuid, name: x.name, qty: x.qty, solo: !!x.solo, ...(feud ? { camp: x.camp ?? "foe" } : {}), hp, enemy: x.enemy, body: x.enemy.body, ...tune(x.enemy, false)
    });
    for (const a of allies) if (a.enemy?.body) A.push(npc(a, full ? a.enemy.body.hp : a.enemy.body.hpNow));
    const B = foes.filter((f) => f.enemy?.body).map((f) => npc(f, f.enemy.body.hp));
    return { A, B };
  }

  /** Прочитать существ; key — без повторов: один вид может стоять в обоих лагерях */
  async #read(list) {
    const keys = uniqueKeys(list);
    return Promise.all(list.map(async (x, i) => ({
      uuid: x.uuid, key: keys[i], camp: campOf(x), name: x.name ?? x.entry?.name, qty: x.qty, solo: !!x.solo, enemy: await Bestiary.enemy(x.uuid)
    })));
  }

  /** Что сейчас в окне: пока отряд, враги и веса те же, расчёты не повторяем — окно перерисовывается и по пустякам */
  #nowKey(party) {
    const d = this.draft;
    return JSON.stringify([
      d.basis, d.support, this.#stand(), Store.tuning().supportWeight, party.map((p) => [p.uuid, this.#fighters.get(p.uuid)?.stamp, p.hp.value, p.hp.temp]),
      d.foes.map((f) => [f.uuid, f.qty, f.side, !!f.solo, worldStamp(f.uuid)])
    ]);
  }

  /** Содействие для того, что сейчас в окне */
  async #planNow(party, foes, allies) {
    const key = this.#nowKey(party);
    if (this.#planMemo?.key !== key) this.#planMemo = { key, plan: await this.#plan(party, foes, allies) };
    return this.#planMemo.plan;
  }

  /** Бой по ходам для того, что сейчас в окне; basis — отряд «сейчас» или «в полной силе» */
  async #battleNow(party, foes, allies, basis = this.draft.basis) {
    const key = `${this.#nowKey(party)}|${this.draft.rules}|${basis}`;
    const memo = (this.#battleMemo ??= new Map());
    if (!memo.has(key)) {
      if (memo.size >= 4) memo.clear();
      memo.set(key, await this.#battle(party, foes, allies, basis));
    }
    return memo.get(key);
  }

  /**
   * Бой по ходам, разыгранный много раз: отряд и те, кто за него, против врагов — с содействием, если оно посчитано.
   * foes, allies — строки черновика; basis — отряд «сейчас» или «в полной силе». Содействие — если не выключено. Сложность — по исходу боя.
   */
  async #battle(party, foes, allies, basis = this.draft.basis, runs = 400) {
    if (!party.length || !foes.length) return null;
    const { A, B } = this.#units(party, await this.#read(foes), await this.#read(allies), basis);
    // Своя раскладка содействия: выключающие умения (сон, удержание, изгнание) бой разыгрывает поштучно
    const plan = this.draft.support === false ? null : planSupport({ A, B, discrete: true });
    const maxOf = new Map(party.map((p) => [p.uuid, p.hp.max]));
    const unit = (side) => (u) => {
      // Содействие: бафф, помеха и время на них — средним за бой; временные хиты и прибавка к максимуму — в хитах
      const s = plan?.state(side, u.key, "w");
      const hp = s?.body?.hp ?? u.hp;
      return {
        key: u.key, name: u.name, side, camp: u.camp ?? null, pc: !!u.pc, qty: u.qty, hp,
        max: Math.max(hp, u.pc ? maxOf.get(u.key) ?? hp : u.body?.hp ?? hp), enemy: s ? s.enemy : u.enemy, body: s?.body ?? u.body,
        conc: plan?.concOf?.(side, u.key) ?? null, controls: plan?.controls?.(side, u.key) ?? [], slots: u.slots ?? {}, type: u.type ?? ""
      };
    };
    const stats = simulate({ units: [...A.map(unit("A")), ...B.map(unit("B"))], heal: plan?.heal ?? null, plannedRounds: plan?.rounds ?? FIGHT_ROUNDS, runs });
    return stats ? { stats, rating: battleRating(stats, this.draft.rules) } : null;
  }

  /** Содействие за весь бой: кто что применит и во сколько раз это меняет тяжесть боя */
  async #plan(party, foes, allies = []) {
    if (this.draft.support === false || !party.length || !foes.length) return null;
    const { A, B } = this.#units(party, await this.#read(foes), await this.#read(allies));
    if (!B.length) return null;
    const plan = planSupport({ A, B });
    return { ...plan, k: plan.factor ** Store.tuning().supportWeight };
  }

  #tables() {
    return this.draft.rules === "2014" ? null : (CONFIG.DND5E.ENCOUNTER_DIFFICULTY ?? BUDGET_2024);
  }

  #numbers(party) {
    const { rules } = this.draft;
    const table = this.#tables();
    const full = partyThresholds(party.map((p) => ({ level: p.level })), rules, table);
    const now = partyThresholds(party.map((p) => ({ level: p.level, readiness: p.ready.value })), rules, table);
    const budget = (l) => (table ?? BUDGET_2024)[Math.min(20, l)]?.[2] ?? 0;
    const avg = partyReadiness(party.map((p) => ({ level: p.level, readiness: p.ready.value })), budget);
    return { full, now, avg };
  }

  #filters() {
    const f = Store.load("filters");
    const libs = Store.load("libraries");
    const sources = {};
    for (const s of Bestiary.sources()) sources[s.id] = this.#libOn(s, libs);
    return {
      ...f, crMin: f.crMin ?? undefined, crMax: f.crMax ?? undefined, sources, order: this.#libOrder(libs)
    };
  }

  #libOn(s, libs) {
    return libs.toggles[s.id.replaceAll(".", "|")] ?? !s.off;
  }

  #libOrder(libs = Store.load("libraries")) {
    const ids = Bestiary.sources().map((s) => s.id);
    return [...libs.order.filter((id) => ids.includes(id)), ...ids.filter((id) => !libs.order.includes(id))];
  }

  async #pool() {
    return filterEntries((await Bestiary.load()).filter((e) => !e.worldAlly), this.#filters());
  }

  /** Кто может драться на стороне отряда: нейтралы и дружелюбные мира, добрые из библиотек */
  async #allyPool() {
    const { sources, rules, order, prefer, blacklist } = this.#filters();
    const from = this.draft.allyFrom;
    const list = (await Bestiary.load()).filter((e) => (e.source === "world" ? e.worldAlly && from !== "libs" : e.good && from !== "world"));
    return filterEntries(list, { sources, rules: from === "world" ? [] : rules, order, prefer, blacklist });
  }

  /** За кого отряд: "ally" — за «Других», "foe" — за «Одних», "none" — ни за кого */
  #stand() {
    return standOf(this.draft);
  }

  /** Лагерь целиком: "foe" — «Одни», "ally" — «Другие» */
  #camp(id) {
    return this.draft.foes.filter((f) => campOf(f) === id);
  }

  /** Враги отряда: чужой лагерь, а если отряд ни за кого — оба */
  #foes() {
    const stand = this.#stand();
    return this.draft.foes.filter((f) => isHostile(f, stand));
  }

  /** Кто дерётся за отряд */
  #allies() {
    const stand = this.#stand();
    return this.draft.foes.filter((f) => !isHostile(f, stand));
  }

  /**
   * Сколько опыта врагов снимают союзники: доля снятых хитов плюс доля принятых ударов.
   * foes, allies: [{uuid, xp, qty, side}]. Кого-то не разобрали — прежняя оценка по опыту союзника.
   * Отряд ни за кого (feud): союзников нет, но лагеря бьют и друг друга — каждый теряет часть своей угрозы.
   */
  async #relief(foes, allies, partySize, value) {
    const k = Store.tuning().allyRelief;
    const read = (list) => Promise.all(list.map(async (x) => ({ qty: x.qty, enemy: await Bestiary.enemy(x.uuid) })));
    if (this.#stand() === "none") {
      const one = foes.filter((f) => campOf(f) === "foe"), two = foes.filter((f) => campOf(f) === "ally");
      const xp = (list) => list.reduce((n, f) => n + (f.xp ?? 0) * f.qty, 0);
      const all = xp(foes);
      if (!one.length || !two.length || !(all > 0)) return { share: null, n: 0 };
      const v1 = value * xp(one) / all, v2 = value * xp(two) / all;
      const feud = feudShare(await read(one), await read(two), partySize, { full: this.draft.basis === "full" });
      const cut = (s, v) => Math.min(1, (s.dealt + s.taken) * k) * v;
      // Кого-то не разобрали — слабый лагерь связывает сильный на свой опыт
      return { share: null, n: Math.round(feud ? cut(feud.one, v1) + cut(feud.two, v2) : Math.min(v1, v2) * k) };
    }
    const share = allies.length && foes.length ? allyShare(await read(foes), await read(allies), partySize, { full: this.draft.basis === "full" }) : null;
    if (share) return { share, n: Math.round(Math.min(1, (share.dealt + share.taken) * k) * value) };
    return { share, n: Math.round(allies.reduce((n, a) => n + (a.xp ?? 0) * a.qty, 0) * k) };
  }

  async #shots(foes, party, allies = []) {
    const list = await this.#read(foes);
    // Строки идут в порядке отряда
    const targets = party.map((p) => pcTarget(p, this.draft.basis === "full"));
    if (this.draft.support === false || !party.length) return { list, rows: oneShotCheck(list, targets) };
    // К первому удару врага уже действует пассивное, наложенное заранее и реакции — остальное наложить не успеют
    const { A, B } = this.#units(party, list, await this.#read(allies));
    const quick = planSupport({ A, B, quick: true });
    const armed = list.map((f) => ({ ...f, enemy: f.enemy ? quick.state("B", f.key, "w1")?.enemy ?? f.enemy : null }));
    const rows = oneShotCheck(armed, targets.map((t) => ({ ...t, ...(quick.state("A", t.uuid, "w1")?.body ?? {}), uuid: t.uuid, name: t.name })));
    return { list, rows };
  }

  /* --------------------------------- Контекст --------------------------------- */

  async _prepareContext() {
    const ctx = {
      tab: this.#tab,
      tabs: ["battle", "support", "libs", "tuning", "boss"].map((id) => ({ id, label: loc(`Tabs.${id}`), active: id === this.#tab })),
      is: { [this.#tab]: true }
    };
    if (this.#tab === "battle") Object.assign(ctx, await this.#battleContext());
    else if (this.#tab === "support") Object.assign(ctx, await this.#supportContext());
    else if (this.#tab === "libs") Object.assign(ctx, await this.#libsContext());
    else if (this.#tab === "tuning") Object.assign(ctx, await this.#tuningContext());
    else Object.assign(ctx, this.#bossContext());
    return ctx;
  }

  async #battleContext() {
    const d = this.draft;
    const party = await this.#party();
    const { full, now, avg } = this.#numbers(party);
    const stand = this.#stand();
    const foes = this.#foes();
    const allies = this.#allies();
    const one = this.#camp("foe"), two = this.#camp("ally");
    // Два лагеря лицом к лицу — когда есть вторая сторона, включён VS или отряд встал не как обычно
    const duel = two.length > 0 || d.vs || stand !== "ally";
    const plain = rate(foes, full, d.rules, party.length);
    const { share, n: relief } = await this.#relief(foes, allies, party.length, plain.value);
    // Содействие считаем для выбранного «сейчас / в полной силе» и тем же множителем правим вторую оценку
    const plan = await this.#planNow(party, foes, allies);
    const k = plan?.k ?? 1;
    const rFull = rate(foes, full, d.rules, party.length, relief, k);
    const rNow = rate(foes, now, d.rules, party.length, relief, k);
    const battle = await this.#battleNow(party, foes, allies);
    const other = battle ? await this.#battleNow(party, foes, allies, d.basis === "full" ? "now" : "full") : null;
    const enemyOf = new Map();
    const shots = await this.#shots(foes, party, allies);
    const kills = shots.rows.filter((r) => r.kill);
    foes.forEach((x, i) => enemyOf.set(x, shots.list[i]?.enemy));
    for (const a of allies) enemyOf.set(a, await Bestiary.enemy(a.uuid));
    const row = (x) => this.#foeContext(x, d.foes.indexOf(x), enemyOf.get(x), stand);
    const camp = (id, list) => ({
      id, title: loc(id === "foe" ? "Battle.CampOne" : "Battle.CampTwo"), list: list.map(row), any: list.length > 0,
      size: list.length <= 2 ? "few" : list.length <= 4 ? "some" : "many",
      xp: list.length ? fmt("Battle.CampXP", { xp: num(list.reduce((n, f) => n + (f.xp ?? 0) * f.qty, 0)) }) : "",
      mine: stand === id, chip: loc(stand === id ? "Battle.StandOn" : "Battle.Stand")
    });
    const unread = shots.list.filter((f) => !f.enemy || f.enemy.notes.some((n) => ["multiattack", "noDamage", "formula", "legendary", "spells"].includes(n)));

    const habitat = this.#choice("habitats", CONFIG.DND5E.habitats ?? {});
    const type = this.#choice("types", CONFIG.DND5E.creatureTypes ?? {});
    const size = this.#choice("sizes", CONFIG.DND5E.actorSizes ?? {});
    const f = Store.load("filters");
    const groups = game.actors.filter((a) => a.type === "group");
    const gauge = (key, r, th) => ({
      key, label: r.label ? loc(`Diff.${r.label}`) : loc("Diff.none"), cls: r.label ?? "none",
      value: r.value, valueText: num(r.value), ...this.#scale(r.value, th, r.label)
    });
    // Крупно — оценка для выбранного «сейчас / в полной силе», вторая — строкой под ней
    const basisFull = d.basis === "full";
    const gFull = gauge("full", rFull, full), gNow = gauge("now", rNow, now);
    const avgPct = pct(avg);
    const dmgScale = Math.max(1, ...shots.rows.map((x) => Math.max(x.hp, x.full))) * 1.04;
    const filterN = [habitat, type, size].filter((c) => !c.any).length;

    return {
      rules: { is2014: d.rules === "2014", is2024: d.rules !== "2014" },
      groups: groups.map((g) => ({ uuid: g.uuid, name: g.name, count: g.system.members?.length ?? 0 })),
      party: party.map((p, i) => this.#pcContext(p, foes.length ? shots.rows[i] : null, dmgScale)),
      hasParty: party.length > 0,
      avg: { pct: avgPct, tone: toneOf(avgPct) },
      main: basisFull ? gFull : gNow, alt: basisFull ? gNow : gFull,
      altText: basisFull ? fmt("Battle.AltNow", { pct: avgPct }) : loc("Battle.AltFull"),
      xpNote: [
        d.rules === "2014" && rFull.count ? fmt("Battle.Mult", { xp: num(rFull.xp), mult: num(rFull.mult, 1), value: num(Math.round(rFull.xp * rFull.mult)) }) : "",
        relief && foes.length ? fmt(stand === "none" ? "Battle.XPFeud" : "Battle.XPRelief", { xp: num(plain.value), n: num(relief) }) : "",
        Math.abs(k - 1) >= 0.005 ? fmt("Battle.XPSupport", { f: num(k, 2) }) : ""
      ].filter(Boolean).join(" · "),
      sup: this.#supContext(plan, k, party.length > 0 && foes.length > 0 && (!!plan || d.support === false)),
      foes: foes.map(row), duel, camps: duel ? [camp("foe", one), camp("ally", two)] : null,
      foeMode: foes.length <= 1 ? "big" : foes.length <= 3 ? "mid" : "row",
      // Строка под лагерями: что даёт отряду выбранная сторона
      reliefText: !duel ? ""
        : stand === "none" ? (one.length && two.length ? fmt("Battle.Feud", { n: num(relief) }) : loc("Battle.FeudOne"))
          : !foes.length ? (allies.length ? loc("Battle.NoEnemy") : "")
            : !allies.length ? "" : share ? fmt("Battle.ReliefShare", {
              n: num(relief), dmg: num(Math.round(share.damage)), hp: num(share.hp), dealt: pct(share.dealt), taken: pct(share.taken), rounds: FIGHT_ROUNDS
            }) : fmt("Battle.Relief", { n: num(relief) }),
      hasFoes: foes.length > 0, hasAny: d.foes.length > 0,
      shot: foes.length && party.length ? {
        danger: kills.some((k) => k.solo), warn: kills.length > 0 && !kills.some((k) => k.solo),
        title: [
          kills.some((k) => k.solo) ? fmt("Shot.Danger", { names: kills.filter((k) => k.solo).map((k) => k.name).join(", ") }) : "",
          kills.some((k) => !k.solo) ? fmt("Shot.Focus", { names: kills.filter((k) => !k.solo).map((k) => k.name).join(", ") }) : ""
        ].filter(Boolean).join(" ") || loc("Shot.Safe"),
        coverage: fmt("Shot.Coverage", { ok: shots.list.length - unread.length, all: shots.list.length }),
        limits: loc(d.support === false ? "Shot.Limits" : "Shot.LimitsSup"),
        unread: unread.map((u) => ({
          name: u.name, why: u.enemy ? u.enemy.notes.filter((n) => n !== "spellList" && n !== "anyAttack").map((n) => loc(`Note.${n}`)).join("; ") : loc("Note.missing")
        }))
      } : null,
      battle, verdict: battle && party.length ? this.#verdict(battle, other, basisFull, avgPct) : null, draft: d, autoName: d.foes.length ? autoName(d.foes) : loc("Encounter.Untitled"),
      saved: !!(d.encounter && fromUuidSync(d.encounter)),
      pick: {
        targets: TARGETS[d.rules].map((t) => ({ id: t, label: loc(`Diff.${t}`), on: d.target[d.rules] === t })),
        basis: ["now", "full"].map((b) => ({ id: b, label: loc(`Pick.${b}`), on: d.basis === b })),
        comps: COMPOSITIONS.map((c) => ({ id: c, label: loc(`Pick.${c}`), on: d.composition === c })),
        crMin: f.crMin ?? "", crMax: f.crMax ?? "", habitat, type, size, filterN, popOpen: this.#popOpen, safeFirst: d.safeFirst, vs: d.vs,
        allyFrom: ["all", "world", "libs"].map((id) => ({ id, label: loc(`Pick.allies_${id}`), on: d.allyFrom === id })),
        busy: this.#busy, can: party.length > 0 && !this.#busy,
        count: Bestiary.loaded ? fmt("Pick.Count", { n: num((await this.#pool()).length) }) : loc("Pick.NotLoaded"),
        variants: this.#variants?.map((v, i) => ({
          i, on: i === this.#taken, ...variantSides(v, stand),
          info: v.battle ? fmt("Pick.InfoBattle", { label: loc(`Diff.${v.battle.rating.label}`), win: pct(v.battle.stats.win), down: pct(v.battle.stats.down), xp: num(v.rating.value) })
            : fmt("Pick.Info", { xp: num(v.rating.value), label: loc(`Diff.${v.rating.label}`) }),
          outside: !v.inside,
          solo: v.solo.join(", "), focus: v.focus.join(", "), unsure: v.unsure, safe: !v.kills.length && !v.unsure
        })) ?? null,
        empty: this.#variants?.length === 0,
        outcome: this.#variants?.length ? outcomeText(this.#outcome) : "", grim: this.#outcome?.safe === 0
      }
    };
  }

  /** Строка «Содействие» на вкладке «Бой»: итог и сколько не учтено; подробности — на своей вкладке */
  #supContext(plan, k, ready) {
    if (!ready) return null;
    if (!plan) return { off: true };
    const p = plan.parts;
    const bits = [
      delta(p.foeDamage) ? fmt("Sup.FoeDamage", { v: delta(p.foeDamage) }) : "", delta(p.partyDamage) ? fmt("Sup.PartyDamage", { v: delta(p.partyDamage) }) : "",
      delta(p.partyHp) ? fmt("Sup.PartyHp", { v: delta(p.partyHp) }) : "", delta(p.foeHp) ? fmt("Sup.FoeHp", { v: delta(p.foeHp) }) : ""
    ].filter(Boolean);
    return {
      summary: bits.length ? bits.join(" · ") : loc("Sup.None"), factor: Math.abs(k - 1) >= 0.005 ? fmt("Sup.Factor", { f: num(k, 2) }) : "",
      skippedN: new Set(plan.skipped.map((x) => `${splitName(x.by).name}|${x.name}`)).size
    };
  }

  /** Вкладка «Содействие»: кто на чьей стороне, кто что применит, что это меняет и чего посчитать не удалось */
  async #supportContext() {
    const d = this.draft;
    const party = await this.#party();
    const foes = this.#foes(), allies = this.#allies();
    if (!party.length || !foes.length) return { sup: null };
    const plan = await this.#planNow(party, foes, allies);
    if (!plan) return { sup: { off: d.support === false, unread: d.support !== false } };
    const short = (name) => splitName(name).name;
    const row = (e) => ({
      name: e.name,
      to: e.toSelf ? loc("Sup.self") : e.whole ? loc(e.foes ? "Sup.allFoes" : "Sup.all") : [...new Set(e.to.map(short))].join(", "),
      how: [
        fmt(`Sup.how_${e.how}`, { r: e.round }), e.conc ? loc("Sup.conc") : "",
        e.foes && e.chance < 0.995 ? fmt("Sup.chance", { p: pct(e.chance) }) : "",
        e.heal ? fmt(e.temp ? "Sup.temp" : "Sup.heal", { n: num(e.heal) }) : "", e.times > 1 ? `×${e.times}` : ""
      ].filter(Boolean).join(", ")
    });
    // Состав сторон: чтобы было видно, кто с кем заодно
    const face = (x, key, qty, ally = false) => ({ uuid: x.uuid, key, name: short(x.name), img: x.img || NO_IMAGE, alt: x.alt ?? "", qty, many: qty > 1, ally });
    // Существо можно отметить «сам по себе» прямо здесь: i — его место в черновике. Ключи — те же, что у расчёта
    const npc = (x, key, ally) => ({ ...face(x, key, x.qty, ally), npc: true, i: d.foes.indexOf(x), solo: !!x.solo });
    const keysA = uniqueKeys(allies), keysB = uniqueKeys(foes);
    const rosterA = [...party.map((p) => face(p, p.uuid, 1)), ...allies.map((a, i) => npc(a, keysA[i], true))];
    const rosterB = foes.map((f, i) => npc(f, keysB[i], false));
    const groups = (side, roster) => {
      const out = [];
      for (const e of plan.log) {
        if (e.side !== side) continue;
        let g = out.find((x) => x.key === e.byKey);
        if (!g) {
          const who = roster.find((r) => r.key === e.byKey);
          out.push((g = { key: e.byKey, uuid: who?.uuid ?? e.byKey, name: who?.name ?? short(e.by), img: who?.img ?? NO_IMAGE, alt: who?.alt ?? "", qty: who?.qty ?? 1, many: who?.many, solo: !!who?.solo, rows: [] }));
        }
        g.rows.push(row(e));
      }
      return out;
    };
    // Число и цвет: зелёное — отряду на руку, красное — во вред
    const stat = (key, ratio, goodUp) => ({ label: loc(`Sup.l_${key}`), value: delta(ratio) || "0 %", tone: !delta(ratio) ? "flat" : (ratio > 1) === goodUp ? "good" : "bad" });
    const p = plan.parts;
    // Неучтённое — по причинам: «призыв: Жозефина — Фамильяр; Доктор Лихт — Могильный заряд, Оживление оружия»
    const seen = new Set();
    const reasons = new Map();
    for (const x of plan.skipped) {
      const who = short(x.by);
      if (seen.has(`${who}|${x.name}`)) continue;
      seen.add(`${who}|${x.name}`);
      const people = reasons.get(x.why) ?? reasons.set(x.why, new Map()).get(x.why);
      people.set(who, [...(people.get(who) ?? []), x.detail && x.why !== "soft" ? `${x.name} (${x.detail})` : x.name]);
    }
    return {
      sup: {
        sides: [
          { id: "A", cls: "l", title: loc("Battle.Party"), roster: rosterA, groups: groups("A", rosterA), stats: [stat("partyDamage", p.partyDamage, true), stat("partyHp", p.partyHp, true)] },
          { id: "B", cls: "r", title: loc("Battle.Foes"), roster: rosterB, groups: groups("B", rosterB), stats: [stat("foeDamage", p.foeDamage, false), stat("foeHp", p.foeHp, false)] }
        ],
        factor: num(plan.k, 2), factorTone: Math.abs(plan.k - 1) < 0.005 ? "flat" : plan.k > 1 ? "bad" : "good",
        skipped: [...reasons].map(([why, people]) => ({ why: loc(`Sup.why_${why}`), list: [...people].map(([who, names]) => `${who} — ${names.join(", ")}`).join("; ") })),
        skippedN: seen.size, feud: this.#stand() === "none"
      }
    };
  }

  /** Выпадающий список «Бой»: один вариант, «любой» или «несколько (n)» с вкладки фильтров */
  #choice(key, config) {
    const cur = Store.load("filters")[key] ?? [];
    const options = Object.entries(config).map(([id, c]) => ({ id, label: c.label ?? c, selected: cur.length === 1 && cur[0] === id }));
    options.sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang));
    return { key, options, any: !cur.length, many: cur.length > 1 ? fmt("Pick.Many", { n: cur.length }) : null };
  }

  /**
   * Вердикт по розыгрышу боя: ступень, где на шкале, и факты, из которых она сложилась.
   * other — тот же бой для второго основания («в полной силе» / «сейчас»)
   */
  #verdict(b, other, basisFull, avgPct) {
    const rules = this.draft.rules === "2014" ? 2014 : 2024;
    const { stats: s, rating: r } = b;
    const names = LABELS[rules];
    const word = (n) => (n === "extreme" ? loc("Diff.beyond") : loc(`Diff.${n}`).toLowerCase());
    const fell = s.fell.filter((f) => f.p >= 0.05).map((f) => `${splitName(f.name).name} ${pct(f.p)} %`).join(" · ");
    const facts = [
      { key: "win", icon: "fa-trophy", text: fmt("Verdict.Win", { win: pct(s.win), rounds: num(s.rounds, 1), roundsWord: loc(Number.isInteger(Math.round(s.rounds * 10) / 10) && Math.round(s.rounds) !== 1 ? "Verdict.RoundsMany" : "Verdict.Rounds") }) },
      { key: "lost", icon: "fa-heart", text: [fmt("Verdict.Lost", { lost: pct(s.lost) }), s.slots !== null ? fmt("Verdict.Slots", { slots: pct(s.slots) }) : ""].filter(Boolean).join(", ") },
      { key: "down", icon: "fa-user-injured", text: s.down >= 0.005 ? fmt("Verdict.Down", { down: pct(s.down) }) : loc("Verdict.NoDown"), sub: fell },
      s.lose >= 0.005 || r.by === "lose" ? { key: "lose", icon: "fa-skull", text: fmt("Verdict.Lose", { lose: pct(s.lose) }) } : null,
      s.stall >= 0.05 ? { key: "stall", icon: "fa-hourglass-half", text: fmt("Verdict.Stall", { stall: pct(s.stall), rounds: MAX_ROUNDS }) } : null
    ].filter(Boolean).map((f) => ({ ...f, decided: f.key === r.by }));
    return {
      label: loc(`Diff.${r.label}`), cls: r.label,
      zones: names.map((n) => ({ cls: n, cur: n === r.label, name: word(n) })),
      pos: share(r.danger, names.length),
      alt: other ? { text: basisFull ? fmt("Battle.AltNow", { pct: avgPct }) : loc("Battle.AltFull"), label: loc(`Diff.${other.rating.label}`), cls: other.rating.label } : null,
      facts, tip: fmt("Verdict.Tip", { runs: num(s.runs) })
    };
  }

  /** Шкала: ступени с названиями, числа на границах, метка опыта */
  #scale(value, th, label) {
    const top = th.at(-1) || 1;
    const max = Math.max(top * 1.3, Math.min(value, top * 2) * 1.04);
    const names = LABELS[this.draft.rules === "2014" ? 2014 : 2024];
    let prev = 0;
    const zones = [...th, max].map((t, i) => {
      const zone = {
        cls: names[i], cur: names[i] === label, flex: Math.max(0, Math.round(t - prev)),
        name: names[i] === "extreme" ? loc("Diff.beyond") : loc(`Diff.${names[i]}`).toLowerCase()
      };
      prev = t;
      return zone;
    });
    return { zones, pos: share(value, max), marks: th.map((t) => ({ pos: share(t, max), text: num(t) })) };
  }

  /** Карточка героя: готовность отрезками и угроза первого раунда */
  #pcContext(p, row, scale) {
    const esc = foundry.utils.escapeHTML;
    const v = pct(p.ready.value);
    const spent = [], tips = [];
    const bar = p.ready.parts.map((x) => {
      let lost = "";
      if (x.key === "slots") lost = x.detail.list.filter((s) => s.value < s.max)
        .map((s) => s.pact ? fmt("Ready.Pact", s) : fmt("Ready.Slot", s)).join(", ");
      if (x.key === "res") lost = x.detail.list.filter((r) => r.value < r.max).map((r) => `${r.name} ${r.value}/${r.max}`).join(", ");
      if (lost) spent.push(lost);
      tips.push(esc(fmt("Ready.Part", { name: loc(`Ready.${x.key}`), got: Math.round(x.points), of: Math.round(x.share) })) + (lost ? `: <em>${esc(lost)}</em>` : ""));
      return { flex: Math.max(1, Math.round(x.share)), fill: v ? Math.round(x.frac * 100) : 0 };
    });
    const factors = p.ready.factors.map((x) => x.key === "exhaustion" ? fmt("Ready.Exhaustion", { n: x.level, f: pct(x.factor) })
      : x.key === "down" ? loc("Ready.Down")
        : fmt("Ready.Condition", { name: CONFIG.statusEffects.find?.((s) => s.id === x.id)?.name ? game.i18n.localize(CONFIG.statusEffects.find((s) => s.id === x.id).name) : (CONFIG.DND5E.conditionTypes?.[x.id]?.name ?? x.id), f: pct(x.factor) }));
    let threat = null;
    if (row) {
      const state = row.down ? "down" : row.kill ? (row.solo ? "shot" : "focus") : row.maybe ? "risk" : "safe";
      threat = {
        state, icon: state === "safe" ? "fa-shield" : state === "focus" ? "fa-users" : "fa-triangle-exclamation",
        text: state === "shot" ? fmt("Threat.Solo", { name: row.solo.name }) : loc(`Threat.${state}`),
        hpPct: share(row.hp, scale), exPct: share(row.expected, scale), mxPct: share(row.full, scale),
        hpHtml: this.draft.basis === "full" ? fmt("Threat.HPFull", { hp: num(row.hp) }) : fmt("Threat.HP", { hp: num(row.hp), max: num(p.hp.max) }),
        dmgHtml: fmt("Threat.Dmg", { exp: num(Math.round(row.expected)), full: num(Math.round(row.full)) })
      };
    }
    return {
      uuid: p.uuid, name: p.name, img: p.img, alt: p.alt, pct: v, tone: toneOf(v), down: p.ready.factors.some((x) => x.key === "down"),
      sub: [p.classes.map((c) => `${c.name} ${c.levels}`).join(" / ") || fmt("Ready.Level", { n: p.level }), fmt("Ready.AC", { n: p.ac })].join(" · "),
      hpText: fmt("Ready.HP", { v: p.hp.value, m: p.hp.max, t: p.hp.temp ? ` +${p.hp.temp}` : "" }),
      bar, barTip: tips.join("<br>"), factors, spent: spent.join(", "), hasWhy: factors.length > 0 || spent.length > 0, threat
    };
  }

  #foeContext(x, i, enemy, stand) {
    const notes = (enemy?.notes ?? ["missing"]).filter((n) => n !== "spellList").map((n) => loc(`Note.${n}`));
    return {
      ...x, i, mine: !isHostile(x, stand), cr: crText(x.cr), xpText: num(x.xp),
      info: fmt("Battle.FoeInfo", { cr: crText(x.cr), xp: num(x.xp) }),
      attacks: enemy?.multi?.text ?? (enemy ? loc("Battle.OneAction") : ""), notes: notes.join("; ")
    };
  }

  async #libsContext() {
    const libs = Store.load("libraries");
    const f = Store.load("filters");
    const entries = await Bestiary.load();
    const sources = new Map(Bestiary.sources().map((s) => [s.id, s]));
    const stat = new Map();
    for (const e of entries) {
      const s = stat.get(e.source) ?? { n: 0, rules: new Set(), habitat: 0 };
      if (e.cr !== null) { s.n++; if (e.rules) s.rules.add(e.rules); if (e.habitat?.length) s.habitat++; }
      stat.set(e.source, s);
    }
    const order = this.#libOrder(libs);
    const shown = order.filter((id) => stat.get(id)?.n);
    const rows = shown.map((id, i) => {
      const s = sources.get(id);
      const st = stat.get(id) ?? { n: 0, rules: new Set(), habitat: 0 };
      const notes = [[...st.rules].sort().join(", ")];
      if (s.off) notes.push(loc(`Lib.off_${s.off}`));
      else if (st.n && !st.habitat) notes.push(loc("Lib.NoHabitat"));
      return { id, on: this.#libOn(s, libs), label: s.label, package: s.package, n: num(st.n), note: notes.filter(Boolean).join(" · "), first: i === 0, last: i === shown.length - 1 };
    });
    const chips = (key, pairs) => ({ key, title: loc(`Filter.${key}`), list: pairs.map(([id, label]) => ({ id, label, on: (f[key] ?? []).includes(id) })) });
    const byLabel = (cfg) => Object.entries(cfg ?? {}).map(([id, c]) => [id, c.label ?? c]).sort((a, b) => a[1].localeCompare(b[1], game.i18n.lang));
    const onEntries = entries.filter((e) => e.cr !== null && this.#libOn(sources.get(e.source), libs));
    const books = [...new Set(onEntries.map((e) => e.book).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    return {
      libs: rows,
      groups: [
        chips("types", byLabel(CONFIG.DND5E.creatureTypes)),
        chips("sizes", Object.entries(CONFIG.DND5E.actorSizes ?? {}).map(([id, c]) => [id, c.label ?? c])),
        chips("habitats", byLabel(CONFIG.DND5E.habitats).filter(([id]) => id !== "any")),
        chips("rules", [["2024", "2024"], ["2014", "2014"]]),
        chips("books", books.map((b) => [b, b]))
      ],
      f: { ...f, crMin: f.crMin ?? "", crMax: f.crMax ?? "" },
      prefer: ["2024", "2014", "order"].map((p) => ({ id: p, label: loc(`Filter.prefer_${p}`), on: f.prefer === p })),
      blacklist: f.blacklist, hasBlack: f.blacklist.length > 0,
      total: fmt("Pick.Count", { n: num((await this.#pool()).length) })
    };
  }

  async #tuningContext() {
    const t = Store.tuning();
    const party = await this.#party();
    // Стандартные классы по алфавиту, затем свои из отряда
    const names = new Map(Object.keys(CLASS_WEIGHTS).map((id) => [id, CONFIG.DND5E.defaultClasses?.[id]?.label ?? loc(`Class.${id}`)]));
    const extra = new Map();
    for (const p of party) for (const c of p.classes) if (c.identifier && !names.has(c.identifier)) extra.set(c.identifier, c);
    const row = (kind, id, label, w, own, die) => ({
      kind, id, label, own, die: die ? fmt("Tuning.Die", { n: die }) : "", cells: WEIGHT_KEYS.map((k) => ({ k, v: w[k], name: `${kind}.${id}.${k}` })),
      total: WEIGHT_KEYS.reduce((n, k) => n + (Number(w[k]) || 0), 0)
    });
    const saved = Store.load("tuning");
    const classes = [...names].map(([id, label]) => row("classes", id, label, t.classes[id], !!saved.classes?.[id], CLASS_DIE[id]));
    for (const [id, x] of extra) classes.push(row("classes", id, x.name, classWeights(x, t), !!saved.classes?.[id], x.die));
    classes.sort((a, b) => a.label.localeCompare(b.label, game.i18n.lang));
    return {
      weightHeads: WEIGHT_KEYS.map((k) => loc(`Ready.${k}`)),
      classes,
      progressions: Object.keys(PROGRESSION_WEIGHTS).map((id) => row("progressions", id, loc(`Tuning.prog_${id}`), t.progressions[id], !!saved.progressions?.[id])),
      conditions: Object.keys(CONDITION_FACTORS).map((id) => ({
        id, label: CONFIG.DND5E.conditionTypes?.[id]?.name ?? (id === "dead" ? loc("Tuning.dead") : id), v: pct(t.conditions[id]), name: `conditions.${id}`
      })),
      exhaustion: pct(t.exhaustionStep), minor: pct(t.minorResource), ally: pct(t.allyRelief), support: pct(t.supportWeight),
      slots: t.slotCost.map((v, i) => ({ level: i + 1, v, name: `slotCost.${i}` }))
    };
  }

  #bossContext() {
    const token = selectedToken();
    const boss = getBossData(token);
    const hp = token?.actor ? getHp(token.actor) : null;
    const rows = ["bodyActorName", "hpPerBody", "initialBodies", "shedFormula", "autoShedOnFastMove", "fastMoveDistance", "bodySpeed", "returnDistance"];
    const key = (k) => k[0].toUpperCase() + k.slice(1);
    return {
      boss: {
        name: token?.name ?? loc("App.NoSelection"), hp: hp?.value ?? "-", max: hp?.max ?? "-", base: boss?.baseMaxHp ?? "-",
        attached: boss?.attachedBodies ?? 0, detached: token ? bodyTokensForBoss(token).length : 0,
        settings: rows.map((k) => ({
          label: loc(`Settings.${key(k)}.Short`),
          value: k === "bodyActorName" ? defaultBodyActorName() : typeof setting(k) === "boolean" ? loc(setting(k) ? "App.Yes" : "App.No") : setting(k)
        })),
        actions: [
          ["bind", "fa-link", "BindBoss"], ["dash", "fa-person-running", "Dash"], ["shedOne", "fa-minus", "ShedOne"], ["spawnOne", "fa-plus", "SpawnOne"],
          ["advance", "fa-arrows-turn-to-dots", "AdvanceBodies"], ["returnAdjacent", "fa-compress", "ReturnAdjacent"],
          ["recalc", "fa-calculator", "Recalculate"], ["reset", "fa-rotate-left", "Reset"]
        ].map(([id, icon, label]) => ({ id, icon, label: loc(`Actions.${label}`) })),
        creators: [
          ["settings", "fa-cog", "OpenSettings"], ["createBody", "fa-user-plus", "CreateBodyActor"]
        ].map(([id, icon, label]) => ({ id, icon, label: loc(`Actions.${label}`) }))
      }
    };
  }

  /* ---------------------------------- Отрисовка --------------------------------- */

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    for (const img of root.querySelectorAll("img.em-subject")) {
      // Нет файла арта — картинка токена, нет и её — силуэт
      img.addEventListener("error", () => {
        const next = img.dataset.alt || NO_IMAGE;
        delete img.dataset.alt;
        if (img.getAttribute("src") !== NO_IMAGE) img.src = next;
      });
      const mark = () => markOpaque(img);
      if (img.complete && img.naturalWidth) mark();
      else img.addEventListener("load", mark);
    }
    for (const el of root.querySelectorAll("[data-field]")) el.addEventListener("change", (ev) => this.#onField(ev));
    const pop = root.querySelector("details.em-pop");
    pop?.addEventListener("toggle", () => { this.#popOpen = pop.open; });
    if (this._emBound) return;
    this._emBound = true;
    // Щелчок мимо окошка фильтров закрывает его
    root.addEventListener("click", (ev) => {
      if (!ev.target.closest?.(".em-pop")) root.querySelector("details.em-pop[open]")?.removeAttribute("open");
    });
    root.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      const zone = ev.target.closest?.("[data-drop]");
      for (const z of root.querySelectorAll("[data-drop].em-over")) if (z !== zone) z.classList.remove("em-over");
      zone?.classList.add("em-over");
    });
    root.addEventListener("dragleave", (ev) => ev.target.closest?.("[data-drop]")?.classList.remove("em-over"));
    root.addEventListener("drop", (ev) => this.#onDrop(ev));
  }

  _onClose(options) {
    super._onClose(options);
    this._emBound = false;
  }

  async #onDrop(ev) {
    ev.preventDefault();
    const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(ev);
    if (data?.type !== "Actor" || !data.uuid) return;
    const zone = ev.target.closest?.("[data-drop]")?.dataset.drop;
    await this.addActor(await fromUuid(data.uuid), zone === "party" ? { party: true } : { ally: zone === "ally" });
  }

  /**
   * Добавить перетащенное: персонажа или группу — в отряд, существо — в лагерь, столкновение — в черновик.
   * ally — во второй лагерь («Другие»); party — существо брошено на сторону отряда и встаёт за него.
   */
  async addActor(actor, { ally = false, party = false } = {}) {
    const d = this.draft;
    if (!actor) return;
    if (party && actor.type === "npc") {
      const stand = this.#stand();
      // Отряд ни за кого, а оба лагеря уже заняты: чью сторону принять, решает ГМ
      if (stand === "none" && this.#camp("ally").length) return ui.notifications.warn(loc("Warnings.NoStand"));
      if (stand === "none") this.#setStand("ally");
      ally = this.#stand() === "ally";
    }
    if (actor.type === "character") {
      if (!d.party.includes(actor.uuid)) d.party.push(actor.uuid);
    } else if (actor.type === "group") this.#addGroup(actor);
    else if (actor.type === "encounter") {
      const { stand, ...rest } = await readEncounter(actor);
      this.#setStand(stand);
      Object.assign(d, rest);
    } else if (actor.type === "npc") this.#addFoe(entryFromActor(actor), ally);
    else return ui.notifications.warn(loc("Warnings.BadDrop"));
    this.#tab = "battle";
    return this.#touch();
  }

  #addGroup(group) {
    const members = (group.system.members ?? []).map((m) => m.actor).filter((a) => a?.type === "character");
    if (!members.length) ui.notifications.warn(loc("Warnings.EmptyGroup"));
    for (const a of members) if (!this.draft.party.includes(a.uuid)) this.draft.party.push(a.uuid);
  }

  #addFoe(entry, ally = false) {
    if (entry.cr === null) ui.notifications.warn(fmt("Warnings.NoCR", { name: entry.name }));
    const same = this.draft.foes.find((f) => f.uuid === entry.uuid && (f.side === "ally") === ally);
    if (same) same.qty++;
    else this.draft.foes.push({ ...entry, qty: 1, locked: false, ...(ally ? { side: "ally" } : {}) });
  }

  async #onField(ev) {
    const el = ev.currentTarget;
    const field = el.dataset.field;
    const value = el.type === "checkbox" ? el.checked : el.value;
    const d = this.draft;
    if (field === "name") {
      d[field] = value;
      return this.#touch({ render: false });
    }
    if (field === "safeFirst" || field === "vs" || field === "support") {
      d[field] = value;
      return this.#touch();
    }
    if (field.startsWith("set.")) return this.#applySet(field.slice(4), value);
    if (field === "group") {
      const group = value ? await fromUuid(value) : null;
      if (group) {
        this.#addGroup(group);
        return this.#touch();
      }
      return;
    }
    if (field.startsWith("qty.")) {
      const foe = d.foes[Number(field.slice(4))];
      if (foe) foe.qty = Math.max(1, Math.min(60, Math.floor(Number(value)) || 1));
      return this.#touch();
    }
    if (field.startsWith("f.")) {
      const key = field.slice(2);
      const f = Store.load("filters");
      if (key === "crMin" || key === "crMax") f[key] = parseCR(value);
      else if (key === "anyHabitat" || key === "skipGood") f[key] = value;
      else if (value !== "__many") f[key] = value ? [value] : [];
      await Store.save("filters", f);
      return this.render();
    }
    if (field.startsWith("t.")) return this.#saveTuning(field.slice(2), value);
  }

  async #saveTuning(path, raw) {
    const t = foundry.utils.deepClone(game.settings.get(MODULE_ID, "tuning") ?? {});
    const v = Number(String(raw).replace(",", "."));
    if (!Number.isFinite(v) || v < 0) return this.render();
    const [kind, id, key] = path.split(".");
    if (kind === "classes" || kind === "progressions") {
      const cur = Store.tuning()[kind][id] ?? await this.#defaultFor(id);
      (t[kind] ??= {})[id] = { ...cur, [key]: Math.min(100, v) };
    } else if (kind === "conditions") (t.conditions ??= {})[id] = Math.min(100, v) / 100;
    else if (kind === "slotCost") {
      t.slotCost = [...Store.tuning().slotCost];
      t.slotCost[Number(id)] = v;
    } else if (kind === "exhaustionStep" || kind === "minorResource" || kind === "allyRelief" || kind === "supportWeight") t[kind] = Math.min(100, v) / 100;
    await Store.save("tuning", t);
    this.render();
  }

  async #defaultFor(id) {
    const t = Store.tuning();
    const cls = (await this.#party()).flatMap((p) => p.classes).find((c) => c.identifier === id);
    return cls ? classWeights(cls, t) : t.progressions.none;
  }

  /* ---------------------------------- Действия --------------------------------- */

  static #onTab(ev, el) {
    this.#popOpen = false;
    this.#tab = el.dataset.tab;
    this.render();
  }

  static async #onUseGroup() {
    const party = game.actors.party ?? game.actors.find((a) => a.type === "group");
    if (!party) return ui.notifications.warn(loc("Warnings.EmptyGroup"));
    this.draft.party = [];
    this.#addGroup(party);
    this.#touch();
  }

  static #onRemovePC(ev, el) {
    this.draft.party = this.draft.party.filter((u) => u !== el.closest("[data-uuid]").dataset.uuid);
    this.#touch();
  }

  static async #onOpenActor(ev, el) {
    const actor = await fromUuid(el.closest("[data-uuid]").dataset.uuid);
    actor?.sheet.render({ force: true });
  }

  /** Переключатели (data-key / data-value) и списки-пилюли (data-field="set.ключ") пишутся в черновик */
  static #onSet(ev, el) {
    return this.#applySet(el.dataset.key, el.dataset.value);
  }

  #applySet(key, value) {
    if (key === "target") this.draft.target = { ...this.draft.target, [this.draft.rules]: value };
    else if (key === "prefer") return Store.save("filters", { ...Store.load("filters"), prefer: value }).then(() => this.render());
    else this.draft[key] = value;
    if (key === "rules") this.#variants = null;
    return this.#touch();
  }

  #foeAt(el) {
    return Number(el.closest("[data-foe]").dataset.foe);
  }

  static #onFoeQty(ev, el) {
    const foe = this.draft.foes[this.#foeAt(el)];
    foe.qty = Math.max(1, Math.min(60, foe.qty + Number(el.dataset.by)));
    this.#touch();
  }

  static #onFoeLock(ev, el) {
    const foe = this.draft.foes[this.#foeAt(el)];
    foe.locked = !foe.locked;
    this.#touch();
  }

  /** «Сам по себе»: своей стороне не помогает и помощи от неё не получает */
  static #onFoeSolo(ev, el) {
    const foe = this.draft.foes[this.#foeAt(el)];
    if (!foe) return;
    foe.solo = !foe.solo;
    this.#touch();
  }

  static #onSwapSide(ev, el) {
    const foes = this.draft.foes;
    const foe = foes[this.#foeAt(el)];
    if (!foe) return;
    const side = foe.side === "ally" ? "foe" : "ally";
    // В том лагере такие уже стоят — встаёт к ним, а не второй строкой
    const same = foes.find((f) => f !== foe && f.uuid === foe.uuid && campOf(f) === side);
    if (same) {
      same.qty += foe.qty;
      foes.splice(foes.indexOf(foe), 1);
    } else foe.side = side;
    this.#touch();
  }

  /** Отряд сменил сторону: карточки подбора собраны под прежние роли и больше не годятся */
  #setStand(stand) {
    if (stand === this.#stand()) return;
    this.draft.stand = stand;
    this.#variants = null;
    this.#taken = -1;
    this.#outcome = null;
  }

  /** «Встать за них»: отряд за этот лагерь; повторный щелчок — ни за кого */
  static #onStand(ev, el) {
    const camp = el.dataset.camp === "ally" ? "ally" : "foe";
    this.#setStand(this.#stand() === camp ? "none" : camp);
    this.#touch();
  }

  static #onFoeRemove(ev, el) {
    this.draft.foes.splice(this.#foeAt(el), 1);
    this.#touch();
  }

  static #onClearFoes() {
    this.#setStand("ally");
    Object.assign(this.draft, { foes: [], name: "", encounter: "" });
    this.#taken = -1;
    this.#touch();
  }

  static async #onFoeReplace(ev, el) {
    const index = this.#foeAt(el);
    const party = await this.#party();
    const { full, now } = this.#numbers(party);
    // Замену тому, кто за отряд, ищем среди тех, кто может за него встать
    const pool = isHostile(this.draft.foes[index], this.#stand()) ? await this.#pool() : await this.#allyPool();
    const exclude = [];
    let entry = null;
    for (let i = 0; i < 8; i++) {
      entry = replacementFor({
        pool, foes: this.draft.foes.map((f) => ({ entry: f, qty: f.qty })), index, exclude,
        thresholds: this.draft.basis === "full" ? full : now, rules: this.draft.rules, partySize: party.length
      });
      if (!entry) break;
      const enemy = await Bestiary.enemy(entry.uuid);
      if (enemy && !enemy.notes.includes("noDamage")) break;
      exclude.push(entry.key);
      entry = null;
    }
    if (!entry) return ui.notifications.warn(loc("Warnings.NoReplacement"));
    const old = this.draft.foes[index];
    this.draft.foes[index] = { ...pickEntry(entry), qty: entry.unique ? 1 : old.qty, locked: old.locked, side: old.side, ...(old.solo ? { solo: true } : {}) };
    this.#touch();
  }

  static async #onBan(ev, el) {
    const { key, name } = el.closest("[data-key]").dataset;
    const f = Store.load("filters");
    if (!f.blacklist.some((b) => b.key === key)) f.blacklist.push({ key, name });
    await Store.save("filters", f);
    // Закреплённые и оставленные свои — не из подбора: из-за них варианты не убираем
    this.#variants = this.#variants?.filter((v) => !v.foes.some((x) => x.entry.key === key && !x.locked && !x.kept)) ?? null;
    ui.notifications.info(fmt("Pick.Banned", { name }));
    this.render();
  }

  static async #onUnban(ev, el) {
    const f = Store.load("filters");
    f.blacklist = f.blacklist.filter((b) => b.key !== el.dataset.key);
    await Store.save("filters", f);
    this.render();
  }

  static async #onBuild() {
    if (this.#busy) return;
    this.#busy = true;
    await this.render();
    try {
      const stand = this.#stand();
      const list = await this.build();
      // Пока подбирали, отряд сменил сторону — карточки собраны под прежние роли
      this.#variants = this.#stand() === stand ? list : null;
      this.#taken = -1;
    } finally {
      this.#busy = false;
      this.render();
    }
  }

  /** Подобрать 3–5 вариантов; каждый проверен на ваншот */
  async build() {
    const d = this.draft;
    const stand = this.#stand();
    const party = await this.#party();
    const { full, now } = this.#numbers(party);
    // Подбор ставит врагов отряда к «Одним», а вторую сторону — к «Другим». Отряд за «Одних» — лагеря меняются местами
    const flip = d.vs && stand === "foe";
    // Без VS подбор лагерей не знает: закреплённые остаются в своём, новые встают к врагам отряда
    const enemyCamp = stand === "foe" ? "ally" : "foe";
    const lockedIn = (camp) => this.#camp(camp).filter((f) => f.locked);
    // Без VS вторую сторону не подбираем: кто сейчас за отряд, тот и остаётся в каждом варианте
    const keep = d.vs ? [] : this.#allies().map((f) => ({ entry: f, qty: f.qty, locked: !!f.locked, kept: true, side: campOf(f) }));
    const keepXp = keep.reduce((n, x) => n + (x.entry.xp ?? 0) * x.qty, 0);
    // Есть вторая сторона: вклад союзников по опыту угадывается грубо — берём вариантов с запасом и отбираем после точного счёта
    const sided = d.vs || keep.length > 0;
    const opts = {
      pool: await this.#pool(), thresholds: d.basis === "full" ? full : now, rules: d.rules, partySize: party.length,
      target: d.target[d.rules], composition: d.composition, count: d.safeFirst ? 150 : sided ? 60 : 30,
      locked: d.vs ? lockedIn(flip ? "ally" : "foe") : this.#foes().filter((f) => f.locked),
      // Свои оттягивают часть врагов: в черновой прикидке — по опыту, точнее — после чтения
      ...(keep.length ? { relief: Math.round(keepXp * Store.tuning().allyRelief) } : {})
    };
    // Отряд ни за кого: вторая сторона врагов не оттягивает, а добавляется к ним — в черновой прикидке на 60 % своего опыта
    const vsOpts = d.vs ? {
      allyPool: await this.#allyPool(), lockedAllies: lockedIn(flip ? "foe" : "ally"), reliefShare: stand === "none" ? -0.6 : Store.tuning().allyRelief
    } : null;
    const make = (o) => {
      if (!d.vs) return buildVariants(o).map((v) => ({ ...v, foes: [...v.foes.map((x) => ({ ...x, side: x.locked ? campOf(x.entry) : enemyCamp })), ...keep] }));
      const list = buildVsVariants({ ...o, ...vsOpts });
      if (flip) for (const v of list) v.foes = v.foes.map((x) => ({ ...x, side: campOf(x) === "ally" ? "foe" : "ally" }));
      return list;
    };
    const item = (x) => ({ name: x.entry.name, uuid: x.entry.uuid, qty: x.qty, xp: x.entry.xp, side: x.side, solo: (!!x.locked || !!x.kept) && !!x.entry.solo });
    const sides = (v) => [v.foes.filter((x) => isHostile(x, stand)).map(item), v.foes.filter((x) => !isHostile(x, stand)).map(item)];
    // Сложность заказывают на шкале боя: опыт — только черновая прикидка, каждый вариант разыгрывается.
    // По пробным вариантам узнаём, сколько опыта этому отряду даёт заказанную ступень, и целим черновик туда
    const band = targetBand(opts.target, d.rules);
    const fight = (v, runs) => this.#battle(party, ...sides(v), d.basis, runs);
    // Попал ли вариант в заказанную ступень — по розыгрышу боя
    const judge = (v, b) => {
      v.battle = b;
      const dg = b?.rating.danger ?? -1;
      v.inside = dg >= band.min && dg < band.max;
      v.miss = v.inside ? 0 : dg < 0 ? Infinity : Math.min(Math.abs(dg - band.min), Math.abs(dg - band.max));
    };
    const rank = (v) => v.solo.length * 10 + v.focus.length * 2 + (v.unsure ? 25 : 0);
    const scaled = (k) => opts.thresholds.map((t) => Math.max(1, Math.round(t * k)));
    let aim = 1;
    for (let step = 0; step < 3; step++) {
      const probe = make({ ...opts, thresholds: scaled(aim), count: 6 }).slice(0, 6);
      if (!probe.length) break;
      await Bestiary.prefetch(probe.flatMap((x) => x.foes.map((y) => y.entry.uuid)));
      const ds = [];
      for (const v of probe) {
        const b = await fight(v, 100);
        if (b) ds.push(b.rating.danger);
      }
      if (!ds.length) break;
      ds.sort((a, b) => a - b);
      const med = ds[Math.floor(ds.length / 2)];
      if (med >= band.min && med < band.max) break;
      // Ступень на шкале боя — примерно треть опыта сверху или снизу
      aim = Math.max(0.25, Math.min(4, aim * 1.35 ** Math.max(-3, Math.min(3, band.aim - med))));
    }
    const variants = make({ ...opts, thresholds: scaled(aim) });
    // Ищем безопасные, пока не наберётся пять; неразобранный урон безопасным не считаем
    const checked = [];
    let safe = 0, hits = 0;
    for (const [i, v] of variants.entries()) {
      // Существа читаем пачками: дальше нужного места не забегаем
      if (i % 30 === 0) await Bestiary.prefetch(variants.slice(i, i + 30).flatMap((x) => x.foes.map((y) => y.entry.uuid)));
      const enemies = v.foes.filter((x) => isHostile(x, stand));
      const [foes, side] = sides(v);
      const { list, rows } = await this.#shots(foes, party, side);
      v.solo = rows.filter((r) => r.kill && r.solo).map((r) => r.name);
      v.focus = rows.filter((r) => r.kill && !r.solo).map((r) => r.name);
      v.kills = [...v.solo, ...v.focus];
      v.unsure = list.some((x) => !x.enemy || x.enemy.notes.some((n) => ["multiattack", "noDamage"].includes(n)));
      // Столпы, призванное оружие и прочее без атак врагами не считаем
      v.blank = list.some((x, k) => !enemies[k].locked && (!x.enemy || x.enemy.notes.includes("noDamage")));
      // Отряд ни за кого, а враги стоят в обоих лагерях (без VS — закреплённые): их драка считается всё равно
      const feud = stand === "none" && enemies.some((x) => campOf(x) === "ally") && enemies.some((x) => campOf(x) === "foe");
      const mixed = d.vs || feud || side.length > 0;
      // Опыт по DMG — справкой на карточке; вклад союзника считаем, когда все прочитаны
      const xps = enemies.map((x) => ({ xp: x.entry.xp, qty: x.qty }));
      const n = mixed ? (await this.#relief(foes, side, party.length, rate(xps, opts.thresholds, d.rules, party.length).value)).n : 0;
      v.rating = rate(xps, opts.thresholds, d.rules, party.length, n);
      // Разыгрываем, только если вариант ещё может войти в пятёрку: при отсеве ваншота пятёрку держат те, у кого он реже
      const top = d.safeFirst ? checked.filter((x) => x.inside).map(rank).sort((a, b) => a - b) : [];
      if (top.length < 5 || rank(v) < top[4]) judge(v, await fight(v, 100));
      else judge(v, null);
      checked.push(v);
      if (!d.safeFirst && v.inside && !v.blank && ++hits >= 8) break;
      if (v.inside && !v.kills.length && !v.unsure && ++safe >= 5) break;
    }
    const seen = checked.length;
    const solid = checked.filter((v) => !v.blank);
    if (solid.length >= 3) checked.splice(0, checked.length, ...solid);
    const order = d.safeFirst ? (a, b) => (b.inside - a.inside) || (rank(a) - rank(b)) : (a, b) => (b.inside - a.inside) || (a.miss - b.miss);
    checked.sort(order);
    // Что вышло из просмотра: сколько исходов безопасны и кого не уберечь ни в одном
    const good = checked.filter((v) => v.inside && !v.kills.length && !v.unsure).length;
    const doomed = good || !checked.length ? [] : checked[0].kills.filter((n) => checked.every((v) => v.kills.includes(n)));
    const hp = new Map(party.map((p) => [p.name, pcTarget(p, d.basis === "full").hp]));
    this.#outcome = d.safeFirst ? { n: seen, safe: good, doomed: doomed.map((name) => ({ name, hp: hp.get(name) ?? 0 })) } : null;
    // Показанные — тем же розыгрышем, что на вкладке «Бой»: числа на карточке совпадут с вердиктом после «Взять»
    // Кто был на грани, после точного счёта может выпасть — берём с запасом
    const shown = distinct(checked, stand).slice(0, 8);
    for (const v of shown) judge(v, await fight(v, 400));
    return shown.sort(order).slice(0, 5);
  }

  static #onTake(ev, el) {
    const i = Number(el.dataset.i);
    const v = this.#variants?.[i];
    if (!v) return;
    this.#taken = i;
    this.draft.foes = v.foes.map((x) => ({ ...pickEntry(x.entry), qty: x.qty, locked: !!x.locked, side: x.side ?? "foe", ...((x.locked || x.kept) && x.entry.solo ? { solo: true } : {}) }));
    this.#touch();
  }

  /** Создать или обновить актёра «Столкновение» */
  async saveEncounter() {
    if (!this.#foes().length) {
      ui.notifications.warn(loc("Warnings.NoFoes"));
      return null;
    }
    const actor = await saveEncounter(this.draft);
    this.draft.encounter = actor.uuid;
    await this.#touch();
    ui.notifications.info(fmt("Encounter.Saved", { name: actor.name }));
    return actor;
  }

  static async #onCreate() {
    const actor = await this.saveEncounter();
    actor?.sheet.render({ force: true });
  }

  static async #onPlace() {
    if (!canvas?.scene) return ui.notifications.warn(loc("Encounter.NoScene"));
    const actor = await this.saveEncounter();
    if (!actor) return;
    // Ждём, пока окно свернётся: иначе быстрая расстановка разворачивает его раньше, и оно остаётся свёрнутым
    await this.minimize();
    try {
      const tokens = await placeEncounter(actor);
      if (tokens?.length) ui.notifications.info(fmt("Encounter.Placed", { n: tokens.length }));
    } finally {
      await this.maximize();
    }
  }

  static async #onChip(ev, el) {
    const { key, id } = el.dataset;
    const f = Store.load("filters");
    const set = new Set(f[key] ?? []);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    f[key] = [...set];
    await Store.save("filters", f);
    this.render();
  }

  static async #onToggleLib(ev, el) {
    const libs = Store.load("libraries");
    const s = Bestiary.sources().find((x) => x.id === el.dataset.id);
    libs.toggles[s.id.replaceAll(".", "|")] = !this.#libOn(s, libs);
    await Store.save("libraries", libs);
    this.render();
  }

  static async #onMoveLib(ev, el) {
    const libs = Store.load("libraries");
    const order = this.#libOrder(libs);
    // Двигаем мимо пустых библиотек, которых в списке не видно
    const shown = [...this.element.querySelectorAll("[data-lib]")].map((r) => r.dataset.lib);
    const other = shown[shown.indexOf(el.dataset.id) + Number(el.dataset.by)];
    if (!other) return;
    const i = order.indexOf(el.dataset.id);
    const j = order.indexOf(other);
    [order[i], order[j]] = [order[j], order[i]];
    libs.order = order;
    await Store.save("libraries", libs);
    this.render();
  }

  static #onReloadLib() {
    Bestiary.reset();
    this.render();
  }

  static async #onResetFilters() {
    const f = Store.load("filters");
    await Store.save("filters", { ...foundry.utils.deepClone(Store.DEFAULT_FILTERS), blacklist: f.blacklist });
    this.render();
  }

  static async #onResetTuning() {
    const yes = await DialogV2.confirm({ window: { title: loc("Tuning.Reset") }, content: `<p>${loc("Tuning.ResetAsk")}</p>` });
    if (!yes) return;
    await Store.save("tuning", {});
    this.render();
  }

  static async #onBoss(ev, el) {
    const id = el.dataset.id;
    if (id === "settings") return game.settings.sheet.render({ force: true });
    if (id === "createBody") await createDefaultBodyActor();
    else {
      const token = selectedToken();
      if (!token) return ui.notifications.warn(loc("Warnings.SelectBoss"));
      const run = {
        bind: () => ensureBoss(token), dash: () => shedBodies(token, rollShedCount()), shedOne: () => shedBodies(token, 1),
        spawnOne: () => spawnBodies(token, 1), advance: () => advanceAllBodies(token), returnAdjacent: () => returnAdjacentBodies(token),
        recalc: () => recalculateBossHp(token), reset: () => resetBoss(token)
      };
      await run[id]?.();
    }
    this.render();
  }
}

/** Слева от черты «VS» — враги отряда, справа — те, кто за него; отряд ни за кого — лагеря как есть */
function variantSides(v, stand) {
  const feud = stand === "none";
  const left = v.foes.filter((x) => (feud ? campOf(x) === "foe" : isHostile(x, stand)));
  const right = v.foes.filter((x) => !left.includes(x));
  const title = (list) => list.map((x) => `${x.entry.name} ×${x.qty}`).join(", ");
  const pics = (list) => list.map((x) => ({ img: x.entry.img, alt: x.entry.alt, many: x.qty > 1, name: x.entry.name, qty: x.qty, uuid: x.entry.uuid, key: x.entry.key }));
  return {
    title: title(left), foes: pics(left), allies: pics(right), hasAllies: right.length > 0,
    forParty: right.length ? fmt(feud ? "Pick.Versus" : "Pick.ForParty", { list: title(right) }) : ""
  };
}

/** Сначала варианты с разными врагами и разными союзниками */
function distinct(list, stand) {
  const used = new Set();
  const first = [], rest = [];
  // Вторая сторона подбора: кто за отряд, а если он ни за кого — лагерь «Другие»
  const other = (x) => (stand === "none" ? campOf(x) === "ally" : !isHostile(x, stand));
  for (const v of list) {
    // Закреплённые и оставленные без VS свои одинаковы во всех вариантах — по ним не различаем
    const picked = v.foes.filter((x) => !x.locked && !x.kept);
    const keys = picked.map((x) => x.entry.key);
    const main = [keys[0], picked.find(other)?.entry.key].filter(Boolean);
    if (main.some((k) => used.has(k))) rest.push(v);
    else {
      first.push(v);
      for (const k of main) used.add(k);
    }
  }
  return [...first, ...rest];
}

/** «Просчитав 139 возможных исходов грядущего конфликта, я нашёл один…» */
function outcomeText(o) {
  if (!o) return "";
  const rule = new Intl.PluralRules(game.i18n.lang);
  const seen = fmt(`Outcome.seen_${rule.select(o.n)}`, { n: num(o.n) });
  if (o.safe) return o.safe === 1 ? fmt("Outcome.one", { seen }) : fmt("Outcome.many", { seen, k: num(o.safe) });
  if (!o.doomed.length) return fmt("Outcome.none", { seen });
  const names = o.doomed.map((x) => fmt("Outcome.who", { name: x.name, hp: num(x.hp) }));
  const who = new Intl.ListFormat(game.i18n.lang, { type: "conjunction" }).format(names);
  return fmt(o.doomed.length === 1 ? "Outcome.doomed" : "Outcome.doomedMany", { seen, who });
}

/** Из записи библиотеки в черновик — только то, что нужно хранить */
function pickEntry(e) {
  const { uuid, key, name, en, img, alt, cr, xp, type, size } = e;
  return { uuid, key, name: name ?? splitName(en).name, en, img, alt, cr, xp, type, size };
}

function parseCR(v) {
  const s = String(v).trim().replace(",", ".");
  if (!s) return null;
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(s);
  const n = m && Number(m[2]) ? Number(m[1]) / Number(m[2]) : Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Арт без прозрачности (портрет на фоне) — рамкой, вырезанный Subject — как есть */
function markOpaque(img) {
  try {
    const c = document.createElement("canvas");
    c.width = c.height = 12;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, 12, 12);
    const px = [0, 11, 132, 143].map((i) => g.getImageData(i % 12, Math.floor(i / 12), 1, 1).data[3]);
    img.classList.toggle("em-opaque", px.filter((a) => a > 200).length >= 3);
  } catch { /* чужой сервер без CORS — оставляем как есть */ }
}

setRefresh(() => EncounterMechanicsApp.refreshBoss());
