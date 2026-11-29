/**
 * Окно «🔥 Encounter Mechanics» (ApplicationV2).
 * Вкладки: «Бой» (отряд слева, враги справа, вердикт сверху, подбор полкой внизу), «Библиотеки и фильтры», «Веса готовности», «Скопление тел».
 */

import {
  MODULE_ID, setting, selectedToken, defaultBodyActorName, getHp, getBossData, bodyTokensForBoss, ensureBoss, recalculateBossHp,
  shedBodies, spawnBodies, advanceAllBodies, returnAdjacentBodies, rollShedCount, createDefaultBodyActor, createDefaultBossActor,
  resetBoss, setRefresh
} from "./body-cluster.mjs";
import { BUDGET_2024, LABELS, partyThresholds, rate, targetWindow, TARGETS } from "./core/difficulty.mjs";
import { readiness, partyReadiness, classWeights } from "./core/readiness.mjs";
import { CLASS_WEIGHTS, CLASS_DIE, PROGRESSION_WEIGHTS, CONDITION_FACTORS, DEFAULT_TUNING } from "./core/defaults.mjs";
import { oneShotCheck, allyShare, FIGHT_ROUNDS } from "./core/damage.mjs";
import { filterEntries } from "./core/library.mjs";
import { buildVariants, buildVsVariants, replacementFor, COMPOSITIONS } from "./core/builder.mjs";
import { splitName } from "./core/names.mjs";
import { snapshotPC, pcTarget, entryFromActor, NO_IMAGE } from "./snapshot.mjs";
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
      foeReplace: EncounterMechanicsApp.#onFoeReplace,
      foeRemove: EncounterMechanicsApp.#onFoeRemove,
      swapSide: EncounterMechanicsApp.#onSwapSide,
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
    return docs.filter((a) => a?.type === "character").map((actor) => {
      const pc = snapshotPC(actor);
      return { ...pc, ready: readiness(pc, tuning) };
    });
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

  #foes() {
    return this.draft.foes.filter((f) => f.side !== "ally");
  }

  #allies() {
    return this.draft.foes.filter((f) => f.side === "ally");
  }

  /**
   * Сколько опыта врагов снимают союзники: доля снятых хитов плюс доля принятых ударов.
   * foes, allies: [{uuid, xp, qty}]. Кого-то не разобрали — прежняя оценка по опыту союзника.
   */
  async #relief(foes, allies, partySize, value) {
    const k = Store.tuning().allyRelief;
    const read = (list) => Promise.all(list.map(async (x) => ({ qty: x.qty, enemy: await Bestiary.enemy(x.uuid) })));
    const share = allies.length && foes.length ? allyShare(await read(foes), await read(allies), partySize, { full: this.draft.basis === "full" }) : null;
    if (share) return { share, n: Math.round(Math.min(1, (share.dealt + share.taken) * k) * value) };
    return { share, n: Math.round(allies.reduce((n, a) => n + (a.xp ?? 0) * a.qty, 0) * k) };
  }

  async #shots(foes, party) {
    const list = await Promise.all(foes.map(async (f) => ({ name: f.name, qty: f.qty, enemy: await Bestiary.enemy(f.uuid) })));
    // Строки идут в порядке отряда
    return { list, rows: oneShotCheck(list, party.map((p) => pcTarget(p, this.draft.basis === "full"))) };
  }

  /* --------------------------------- Контекст --------------------------------- */

  async _prepareContext() {
    const ctx = {
      tab: this.#tab,
      tabs: ["battle", "libs", "tuning", "boss"].map((id) => ({ id, label: loc(`Tabs.${id}`), active: id === this.#tab })),
      is: { [this.#tab]: true }
    };
    if (this.#tab === "battle") Object.assign(ctx, await this.#battleContext());
    else if (this.#tab === "libs") Object.assign(ctx, await this.#libsContext());
    else if (this.#tab === "tuning") Object.assign(ctx, await this.#tuningContext());
    else Object.assign(ctx, this.#bossContext());
    return ctx;
  }

  async #battleContext() {
    const d = this.draft;
    const party = await this.#party();
    const { full, now, avg } = this.#numbers(party);
    const foes = this.#foes();
    const allies = this.#allies();
    const plain = rate(foes, full, d.rules, party.length);
    const { share, n: relief } = await this.#relief(foes, allies, party.length, plain.value);
    const rFull = rate(foes, full, d.rules, party.length, relief);
    const rNow = rate(foes, now, d.rules, party.length, relief);
    const enemyOf = new Map();
    const shots = await this.#shots(foes, party);
    const kills = shots.rows.filter((r) => r.kill);
    foes.forEach((x, i) => enemyOf.set(x, shots.list[i]?.enemy));
    for (const a of allies) enemyOf.set(a, await Bestiary.enemy(a.uuid));
    const row = (x) => this.#foeContext(x, d.foes.indexOf(x), enemyOf.get(x));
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
        relief && foes.length ? fmt("Battle.XPRelief", { xp: num(plain.value), n: num(relief) }) : ""
      ].filter(Boolean).join(" · "),
      foes: foes.map(row), allies: allies.map(row), hasAllies: allies.length > 0,
      foeMode: foes.length <= 1 ? "big" : foes.length <= 3 ? "mid" : "row",
      reliefText: !allies.length || !foes.length ? "" : share ? fmt("Battle.ReliefShare", {
        n: num(relief), dmg: num(Math.round(share.damage)), hp: num(share.hp), dealt: pct(share.dealt), taken: pct(share.taken), rounds: FIGHT_ROUNDS
      }) : fmt("Battle.Relief", { n: num(relief) }),
      hasFoes: foes.length > 0,
      shot: foes.length && party.length ? {
        danger: kills.some((k) => k.solo), warn: kills.length > 0 && !kills.some((k) => k.solo),
        title: [
          kills.some((k) => k.solo) ? fmt("Shot.Danger", { names: kills.filter((k) => k.solo).map((k) => k.name).join(", ") }) : "",
          kills.some((k) => !k.solo) ? fmt("Shot.Focus", { names: kills.filter((k) => !k.solo).map((k) => k.name).join(", ") }) : ""
        ].filter(Boolean).join(" ") || loc("Shot.Safe"),
        coverage: fmt("Shot.Coverage", { ok: shots.list.length - unread.length, all: shots.list.length }),
        unread: unread.map((u) => ({
          name: u.name, why: u.enemy ? u.enemy.notes.filter((n) => n !== "spellList" && n !== "anyAttack").map((n) => loc(`Note.${n}`)).join("; ") : loc("Note.missing")
        }))
      } : null,
      draft: d, autoName: d.foes.length ? autoName(d.foes) : loc("Encounter.Untitled"),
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
          i, on: i === this.#taken, ...variantSides(v),
          forParty: fmt("Pick.ForParty", { list: variantSides(v).allyTitle }),
          info: fmt("Pick.Info", { xp: num(v.rating.value), label: loc(`Diff.${v.rating.label}`) }), outside: !v.inside,
          solo: v.solo.join(", "), focus: v.focus.join(", "), unsure: v.unsure, safe: !v.kills.length && !v.unsure
        })) ?? null,
        empty: this.#variants?.length === 0,
        outcome: this.#variants?.length ? outcomeText(this.#outcome) : "", grim: this.#outcome?.safe === 0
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

  #foeContext(x, i, enemy) {
    const notes = (enemy?.notes ?? ["missing"]).filter((n) => n !== "spellList").map((n) => loc(`Note.${n}`));
    return {
      ...x, i, ally: x.side === "ally", cr: crText(x.cr), xpText: num(x.xp),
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
      exhaustion: pct(t.exhaustionStep), minor: pct(t.minorResource), ally: pct(t.allyRelief),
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
          ["settings", "fa-cog", "OpenSettings"], ["createBoss", "fa-crown", "CreateBossActor"], ["createBody", "fa-user-plus", "CreateBodyActor"]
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
    // Существо, брошенное на сторону отряда, встаёт за отряд
    await this.addActor(await fromUuid(data.uuid), { ally: ev.target.closest?.("[data-drop]")?.dataset.drop === "party" });
  }

  /** Добавить перетащенное: персонажа или группу — в отряд, существо — во враги, столкновение — в черновик */
  async addActor(actor, { ally = false } = {}) {
    const d = this.draft;
    if (!actor) return;
    if (actor.type === "character") {
      if (!d.party.includes(actor.uuid)) d.party.push(actor.uuid);
    } else if (actor.type === "group") this.#addGroup(actor);
    else if (actor.type === "encounter") Object.assign(d, await readEncounter(actor));
    else if (actor.type === "npc") this.#addFoe(entryFromActor(actor), ally);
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
    if (field === "safeFirst" || field === "vs") {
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
    } else if (kind === "exhaustionStep" || kind === "minorResource" || kind === "allyRelief") t[kind] = Math.min(100, v) / 100;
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

  static #onSwapSide(ev, el) {
    const foe = this.draft.foes[this.#foeAt(el)];
    foe.side = foe.side === "ally" ? "foe" : "ally";
    this.#touch();
  }

  static #onFoeRemove(ev, el) {
    this.draft.foes.splice(this.#foeAt(el), 1);
    this.#touch();
  }

  static #onClearFoes() {
    Object.assign(this.draft, { foes: [], name: "", encounter: "" });
    this.#taken = -1;
    this.#touch();
  }

  static async #onFoeReplace(ev, el) {
    const index = this.#foeAt(el);
    const party = await this.#party();
    const { full, now } = this.#numbers(party);
    const ally = this.draft.foes[index].side === "ally";
    const pool = ally ? await this.#allyPool() : await this.#pool();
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
    this.draft.foes[index] = { ...pickEntry(entry), qty: entry.unique ? 1 : old.qty, locked: old.locked, side: old.side };
    this.#touch();
  }

  static async #onBan(ev, el) {
    const { key, name } = el.closest("[data-key]").dataset;
    const f = Store.load("filters");
    if (!f.blacklist.some((b) => b.key === key)) f.blacklist.push({ key, name });
    await Store.save("filters", f);
    this.#variants = this.#variants?.filter((v) => !v.foes.some((x) => x.entry.key === key && !x.locked)) ?? null;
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
      this.#variants = await this.build();
      this.#taken = -1;
    } finally {
      this.#busy = false;
      this.render();
    }
  }

  /** Подобрать 3–5 вариантов; каждый проверен на ваншот */
  async build() {
    const d = this.draft;
    const party = await this.#party();
    const { full, now } = this.#numbers(party);
    const opts = {
      pool: await this.#pool(), thresholds: d.basis === "full" ? full : now, rules: d.rules, partySize: party.length,
      target: d.target[d.rules], composition: d.composition, locked: this.#foes().filter((f) => f.locked), count: d.safeFirst ? 150 : d.vs ? 60 : 10
    };
    const variants = d.vs
      ? buildVsVariants({ ...opts, allyPool: await this.#allyPool(), lockedAllies: this.#allies().filter((f) => f.locked), reliefShare: Store.tuning().allyRelief })
      : buildVariants(opts);
    // Ищем безопасные, пока не наберётся пять; неразобранный урон безопасным не считаем
    const checked = [];
    let safe = 0, hits = 0;
    const win = d.vs ? targetWindow(opts.target, opts.thresholds, d.rules) : null;
    for (const [i, v] of variants.entries()) {
      // Существа читаем пачками: дальше нужного места не забегаем
      if (i % 30 === 0) await Bestiary.prefetch(variants.slice(i, i + 30).flatMap((x) => x.foes.map((y) => y.entry.uuid)));
      const enemies = v.foes.filter((x) => x.side !== "ally");
      const foes = enemies.map((x) => ({ name: x.entry.name, uuid: x.entry.uuid, qty: x.qty }));
      const { list, rows } = await this.#shots(foes, party);
      v.solo = rows.filter((r) => r.kill && r.solo).map((r) => r.name);
      v.focus = rows.filter((r) => r.kill && !r.solo).map((r) => r.name);
      v.kills = [...v.solo, ...v.focus];
      v.unsure = list.some((x) => !x.enemy || x.enemy.notes.some((n) => ["multiattack", "noDamage"].includes(n)));
      // Столпы, призванное оружие и прочее без атак врагами не считаем
      v.blank = list.some((x, k) => !enemies[k].locked && (!x.enemy || x.enemy.notes.includes("noDamage")));
      if (d.vs) {
        // Подбирали по опыту союзника; теперь, когда все прочитаны, считаем его настоящий вклад
        const side = v.foes.filter((x) => x.side === "ally").map((x) => ({ uuid: x.entry.uuid, xp: x.entry.xp, qty: x.qty }));
        const { n } = await this.#relief(foes, side, party.length, Math.round(v.rating.xp * v.rating.mult));
        v.rating = rate(enemies.map((x) => ({ xp: x.entry.xp, qty: x.qty })), opts.thresholds, d.rules, party.length, n);
        v.inside = v.rating.value >= win.min && v.rating.value <= win.max;
        v.miss = v.inside ? 0 : Math.min(Math.abs(v.rating.value - win.min), Math.abs(v.rating.value - win.max));
      }
      checked.push(v);
      if (!d.safeFirst && d.vs && v.inside && !v.blank && ++hits >= 8) break;
      if (v.inside && !v.kills.length && !v.unsure && ++safe >= 5) break;
    }
    const rank = (v) => v.solo.length * 10 + v.focus.length * 2 + (v.unsure ? 25 : 0);
    const seen = checked.length;
    const solid = checked.filter((v) => !v.blank);
    if (solid.length >= 3) checked.splice(0, checked.length, ...solid);
    if (d.vs) checked.sort((a, b) => (b.inside - a.inside) || (a.miss - b.miss));
    if (d.safeFirst) checked.sort((a, b) => (b.inside - a.inside) || (rank(a) - rank(b)));
    // Что вышло из просмотра: сколько исходов безопасны и кого не уберечь ни в одном
    const good = checked.filter((v) => v.inside && !v.kills.length && !v.unsure).length;
    const doomed = good || !checked.length ? [] : checked[0].kills.filter((n) => checked.every((v) => v.kills.includes(n)));
    const hp = new Map(party.map((p) => [p.name, pcTarget(p, d.basis === "full").hp]));
    this.#outcome = d.safeFirst ? { n: seen, safe: good, doomed: doomed.map((name) => ({ name, hp: hp.get(name) ?? 0 })) } : null;
    return distinct(checked).slice(0, 5);
  }

  static #onTake(ev, el) {
    const i = Number(el.dataset.i);
    const v = this.#variants?.[i];
    if (!v) return;
    this.#taken = i;
    this.draft.foes = v.foes.map((x) => ({ ...pickEntry(x.entry), qty: x.qty, locked: !!x.locked, side: x.side ?? "foe" }));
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
    this.minimize();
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
    if (id === "createBoss") await createDefaultBossActor();
    else if (id === "createBody") await createDefaultBodyActor();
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

/** Враги сверху, союзники снизу — между ними черта «VS» */
function variantSides(v) {
  const side = (ally) => v.foes.filter((x) => (x.side === "ally") === ally);
  const title = (list) => list.map((x) => `${x.entry.name} ×${x.qty}`).join(", ");
  const pics = (list) => list.map((x) => ({ img: x.entry.img, alt: x.entry.alt, many: x.qty > 1, name: x.entry.name, qty: x.qty, uuid: x.entry.uuid, key: x.entry.key }));
  const foes = side(false), allies = side(true);
  return { title: title(foes), foes: pics(foes), allyTitle: title(allies), allies: pics(allies), hasAllies: allies.length > 0 };
}

/** Сначала варианты с разными врагами и разными союзниками */
function distinct(list) {
  const used = new Set();
  const first = [], rest = [];
  for (const v of list) {
    const keys = v.foes.filter((x) => !x.locked).map((x) => x.entry.key);
    const main = [keys[0], v.foes.find((x) => x.side === "ally" && !x.locked)?.entry.key].filter(Boolean);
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
