/** Библиотеки ГМа: индексы компендиумов Actor и актёры мира. Документы целиком читаются только у выбранных. */

import { MODULE_ID } from "./store.mjs";
import { dedupeKey, splitName, isGood, isProper } from "./core/names.mjs";
import { resolveKeys } from "./core/library.mjs";
import { xpForCr } from "./core/difficulty.mjs";
import { snapshotEnemy, subjectImage, fallbackImage, entryFromActor } from "./snapshot.mjs";

/** Выключены, пока ГМ не включит: заброшенные и служебные (призываемые, зоны эффектов) */
const OFF_BY_DEFAULT = {
  fifthpendium: "abandoned", "fifthpendium-homebrewery": "abandoned",
  "chris-premades": "service", ActiveAuras: "service", "gambits-premades": "service", jb2a_patreon: "service", "burn-wow-fx": "service"
};

const FIELDS = [
  "img", "type", "system.details.cr", "system.details.type", "system.details.habitat", "system.details.alignment", "system.traits.size",
  "system.source", "prototypeToken.texture.src"
];

export const WORLD = "world";

class BestiaryClass {
  #entries = null;
  #loading = null;
  #enemies = new Map();

  /** @returns {{id,label,package,off}[]} */
  sources() {
    const out = [{ id: WORLD, label: game.i18n.localize(`${MODULE_ID}.Lib.World`), package: game.world.title, off: null }];
    for (const p of game.packs) {
      if (p.documentName !== "Actor" || !p.visible) continue;
      if (p.metadata.system && p.metadata.system !== "dnd5e") continue;
      out.push({ id: p.collection, label: p.title, package: game.modules.get(p.metadata.packageName)?.title ?? game.system.title, system: p.metadata.packageType === "system", off: OFF_BY_DEFAULT[p.metadata.packageName] ?? null });
    }
    // Дополнения раньше английского SRD системы: при дублях их порядок — приоритет
    return out.sort((x, y) => (x.system ? 1 : 0) - (y.system ? 1 : 0));
  }

  reset() {
    this.#entries = null;
    this.#enemies.clear();
  }

  get loaded() {
    return !!this.#entries;
  }

  /** Все существа библиотек плюс живые актёры мира */
  async load() {
    if (!this.#entries) {
      this.#loading ??= this.#loadPacks().finally(() => (this.#loading = null));
      this.#entries = await this.#loading;
    }
    return resolveKeys([...this.#world(), ...this.#entries]);
  }

  async #loadPacks() {
    const out = [];
    for (const s of this.sources()) {
      if (s.id === WORLD) continue;
      const pack = game.packs.get(s.id);
      try {
        const index = await pack.getIndex({ fields: FIELDS });
        const packBook = pack.metadata.flags?.dnd5e?.sourceBook ?? "";
        for (const e of index) {
          if (e.type !== "npc") continue;
          out.push(toEntry(e, s.id, packBook, e.uuid));
        }
      } catch (err) {
        console.error(`${MODULE_ID} | библиотека ${s.id} не прочиталась`, err);
      }
    }
    return out;
  }

  #world() {
    // Враги из мира — враждебные и безымянные; нейтралы и дружелюбные могут быть только союзниками в VS
    const D = CONST.TOKEN_DISPOSITIONS;
    const out = [];
    for (const a of game.actors) {
      // Хранилища, кучи и торговцы — не враги. Новый флаг Gridventory главнее старого флага Item Piles (как и у самого Gridventory)
      const gv = a.flags?.gridventory;
      if (a.type !== "npc" || gv?.hiddenSystemActor || (gv?.storage ?? a.flags?.["item-piles"]?.data)?.enabled) continue;
      const { disposition, actorLink } = a.prototypeToken;
      const worldAlly = disposition === D.NEUTRAL || disposition === D.FRIENDLY;
      if (!worldAlly && (disposition !== D.HOSTILE || actorLink)) continue;
      out.push({ ...toEntry(a, WORLD, "", a.uuid), ...entryFromActor(a), worldAlly, unique: actorLink || isProper(a.name.replace(/\[.*$/, "")) });
    }
    return out;
  }

  /** Прочитать пачкой: по одному существу на запрос было бы в разы дольше */
  async prefetch(uuids) {
    const byPack = new Map();
    for (const uuid of new Set(uuids)) {
      if (!uuid.startsWith("Compendium.") || this.#enemies.has(uuid)) continue;
      const { collection, id } = foundry.utils.parseUuid(uuid);
      if (!byPack.has(collection)) byPack.set(collection, []);
      byPack.get(collection).push(id);
    }
    await Promise.all([...byPack].map(async ([pack, ids]) => {
      try {
        await pack.getDocuments({ _id__in: ids });
      } catch (err) {
        console.warn(`${MODULE_ID} | библиотека ${pack.collection}: чтение пачкой не удалось`, err);
      }
    }));
  }

  /** Снимок врага для расчёта урона; существа библиотек запоминаются, мира — нет */
  async enemy(uuid) {
    if (this.#enemies.has(uuid)) return this.#enemies.get(uuid);
    let snap = null;
    try {
      const actor = await fromUuid(uuid);
      snap = actor ? await snapshotEnemy(actor) : null;
    } catch (err) {
      console.warn(`${MODULE_ID} | существо не прочиталось: ${uuid}`, err);
    }
    if (uuid.startsWith("Compendium.")) this.#enemies.set(uuid, snap);
    return snap;
  }
}

function toEntry(e, source, packBook, uuid) {
  const d = e.system?.details ?? {};
  const own = splitName(e.name);
  const name = own.name;
  const en = own.en || splitName(e.originalName ?? e.flags?.babele?.originalName ?? "").en;
  const src = e.system?.source ?? {};
  const cr = d.cr === null || d.cr === undefined || d.cr === "" ? null : Number(d.cr);
  return {
    uuid, source, name, en, key: dedupeKey(en || e.name),
    img: subjectImage(e.img, e.prototypeToken?.texture?.src), alt: fallbackImage(e.prototypeToken?.texture?.src),
    cr, xp: cr === null ? 0 : xpForCr(cr, CONFIG.DND5E.CR_EXP_LEVELS),
    type: typeof d.type === "string" ? d.type : (d.type?.value ?? ""),
    size: e.system?.traits?.size ?? "",
    habitat: (d.habitat?.value ?? []).map((h) => h.type).filter(Boolean),
    unique: isProper(name), alignment: d.alignment ?? "", good: isGood(d.alignment),
    rules: src.rules ?? "", book: src.book || packBook || src.custom || ""
  };
}

export const Bestiary = new BestiaryClass();
