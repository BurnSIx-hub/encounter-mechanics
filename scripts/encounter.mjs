/** Актёр «Столкновение» dnd5e: создать, обновить, расставить, прочитать обратно. */

import { MODULE_ID } from "./body-cluster.mjs";
import { entryFromActor } from "./snapshot.mjs";

const loc = (k) => game.i18n.localize(`${MODULE_ID}.${k}`);
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

async function encounterFolder() {
  const found = game.folders.find((f) => f.type === "Actor" && f.getFlag(MODULE_ID, "encounters"));
  if (found) return found;
  return Folder.implementation.create({
    name: loc("Encounter.Folder"), type: "Actor", color: "#e8692c", flags: { [MODULE_ID]: { encounters: true } }
  });
}

/** «Что на кону» и «След в мире» видны только владельцу — секретные блоки */
function notesHTML({ stake, trace }) {
  const block = (title, text) => text.trim()
    ? `<section class="secret" id="secret-${foundry.utils.randomID()}"><h4>${esc(title)}</h4><p>${esc(text).replace(/\n/g, "<br>")}</p></section>`
    : "";
  return block(loc("Battle.Stake"), stake ?? "") + block(loc("Battle.Trace"), trace ?? "");
}

export function autoName(foes) {
  const list = (side) => foes.filter((f) => (f.side === "ally") === side).map((f) => (f.qty > 1 ? `${f.name} ×${f.qty}` : f.name)).join(", ");
  return [list(false), list(true)].filter(Boolean).join(" VS ").slice(0, 120) || loc("Encounter.Untitled");
}

/** Создать новое столкновение или обновить уже созданное из этого черновика */
export async function saveEncounter(draft) {
  const data = {
    name: draft.name.trim() || autoName(draft.foes),
    system: {
      // Союзники лежат во флаге: иначе dnd5e посчитает за них опыт
      members: draft.foes.filter((f) => f.qty > 0 && f.side !== "ally").map((f) => ({ uuid: f.uuid, quantity: { value: f.qty, formula: "" } })),
      description: { full: notesHTML(draft), summary: "" }
    },
    flags: {
      [MODULE_ID]: {
        // loot — место под добычу следующего этапа
        encounter: { stake: draft.stake, trace: draft.trace, party: draft.party, rules: draft.rules, loot: null,
          allies: draft.foes.filter((f) => f.side === "ally").map(({ uuid, qty }) => ({ uuid, qty }))
        }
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
  const members = await actor.system.getMembers();
  const own = actor.getFlag(MODULE_ID, "encounter") ?? {};
  const foes = members.filter((m) => m.actor).map((m) => ({ ...entryFromActor(m.actor), qty: m.quantity?.value ?? 1, locked: false }));
  for (const { uuid, qty } of own.allies ?? []) {
    const ally = await fromUuid(uuid);
    if (ally) foes.push({ ...entryFromActor(ally), qty, locked: false, side: "ally" });
  }
  return { foes, name: actor.name === autoName(foes) ? "" : actor.name, stake: own.stake ?? "", trace: own.trace ?? "", encounter: actor.uuid };
}
