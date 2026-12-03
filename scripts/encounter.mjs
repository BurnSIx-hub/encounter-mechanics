/** Актёр «Столкновение» dnd5e: создать, обновить, расставить, прочитать обратно. */

import { MODULE_ID } from "./body-cluster.mjs";
import { entryFromActor } from "./snapshot.mjs";
import { standOf, packSides, unpackSides } from "./core/sides.mjs";

const loc = (k) => game.i18n.localize(`${MODULE_ID}.${k}`);

async function encounterFolder() {
  const found = game.folders.find((f) => f.type === "Actor" && f.getFlag(MODULE_ID, "encounters"));
  if (found) return found;
  return Folder.implementation.create({
    name: loc("Encounter.Folder"), type: "Actor", color: "#e8692c", flags: { [MODULE_ID]: { encounters: true } }
  });
}

export function autoName(foes) {
  const list = (side) => foes.filter((f) => (f.side === "ally") === side).map((f) => (f.qty > 1 ? `${f.name} ×${f.qty}` : f.name)).join(", ");
  return [list(false), list(true)].filter(Boolean).join(" VS ").slice(0, 120) || loc("Encounter.Untitled");
}

/** Создать новое столкновение или обновить уже созданное из этого черновика */
export async function saveEncounter(draft) {
  const stand = standOf(draft);
  const sides = packSides(draft.foes, stand);
  const data = {
    name: draft.name.trim() || autoName(draft.foes),
    system: {
      // Участники — враги отряда. Кто за отряд, лежит во флаге: иначе dnd5e посчитает за них опыт
      members: sides.members.map((m) => ({ uuid: m.uuid, quantity: { value: m.qty, formula: "" } }))
    },
    flags: {
      [MODULE_ID]: {
        // loot — место под добычу следующего этапа.
        // stand — за кого отряд; allies — кто дерётся за него; second — враги из второго лагеря, когда отряд ни за кого;
        // solo — кто из врагов сам по себе: своей стороне не помогает
        encounter: { party: draft.party, rules: draft.rules, loot: null, stand, allies: sides.allies, second: sides.second, solo: sides.solo }
      }
    }
  };
  const img = draft.foes[0]?.img;
  if (img) data.img = img;
  const existing = draft.encounter ? await fromUuid(draft.encounter) : null;
  if (existing?.type === "encounter") {
    await existing.update(data);
    return existing;
  }
  const folder = await encounterFolder();
  return Actor.implementation.create({ ...data, type: "encounter", folder: folder.id, ownership: { default: 0 } });
}

/** Расставить штатной функцией dnd5e: токены ставит ГМ мышью */
export async function placeEncounter(actor) {
  if (!canvas?.scene) {
    ui.notifications.warn(loc("Encounter.NoScene"));
    return [];
  }
  const placed = await actor.system.placeMembers() ?? [];
  await makeHostile(placed);
  return [...placed, ...await placeAllies(actor)];
}

/** В библиотеках бывают враги с дружелюбным токеном (призванные существа и прочее) */
async function makeHostile(tokens) {
  const { FRIENDLY, NEUTRAL, HOSTILE } = CONST.TOKEN_DISPOSITIONS;
  const updates = tokens.filter((t) => t.disposition === FRIENDLY || t.disposition === NEUTRAL)
    .map((t) => ({ _id: t.id, disposition: HOSTILE }));
  if (updates.length) await canvas.scene.updateEmbeddedDocuments("Token", updates);
}

/** Союзники VS ставятся следом, дружелюбными токенами и вне боевого списка врагов */
async function placeAllies(actor) {
  const list = actor.getFlag(MODULE_ID, "encounter")?.allies ?? [];
  if (!list.length) return [];
  const { TokenPlacement } = dnd5e.canvas;
  const protos = [];
  for (const { uuid, qty } of list) {
    const ally = await dnd5e.documents.Actor5e.fetchExisting(uuid, { folderId: actor.folder?.id ?? null });
    for (let i = 0; i < qty; i++) protos.push(ally.prototypeToken);
  }
  ui.notifications.info(loc("Encounter.PlaceAllies"));
  const data = [];
  for (const placement of await TokenPlacement.place({ tokens: protos })) {
    const { actor: ally, actorLink, appendNumber } = placement.prototypeToken;
    delete placement.prototypeToken;
    const token = await ally.getTokenDocument(placement);
    if (!actorLink && appendNumber) TokenPlacement.adjustAppendedNumber(token, placement);
    data.push({ ...token.toObject(), disposition: CONST.TOKEN_DISPOSITIONS.FRIENDLY });
  }
  return canvas.scene.createEmbeddedDocuments("Token", data);
}

/** Прочитать столкновение в черновик */
export async function readEncounter(actor) {
  const members = (await actor.system.getMembers()).filter((m) => m.actor);
  const own = actor.getFlag(MODULE_ID, "encounter") ?? {};
  const docs = new Map(members.map((m) => [m.actor.uuid, m.actor]));
  const { stand, list } = unpackSides(members.map((m) => ({ uuid: m.actor.uuid, qty: m.quantity?.value ?? 1 })), own);
  const foes = [];
  for (const x of list) {
    const doc = docs.get(x.uuid) ?? await fromUuid(x.uuid);
    if (doc) foes.push({ ...entryFromActor(doc), qty: x.qty, locked: false, ...(x.side === "ally" ? { side: "ally" } : {}), ...(x.solo ? { solo: true } : {}) });
  }
  return { foes, stand, name: actor.name === autoName(foes) ? "" : actor.name, encounter: actor.uuid };
}
