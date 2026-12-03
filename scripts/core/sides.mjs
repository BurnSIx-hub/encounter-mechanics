/**
 * Лагеря VS: «Одни» (side "foe") и «Другие» (side "ally"). Отряд встаёт за любой из них или ни за кого.
 * Чистые функции, без Foundry.
 */

export const campOf = (f) => (f?.side === "ally" ? "ally" : "foe");

/** За кого отряд: "ally" — за «Других» (так было до выбора), "foe" — за «Одних», "none" — ни за кого */
export const standOf = (o) => (o?.stand === "foe" || o?.stand === "none" ? o.stand : "ally");

/** Враг ли существо отряду: чужой лагерь; отряд ни за кого — оба */
export const isHostile = (f, stand) => stand === "none" || campOf(f) !== stand;

/** Ключи без повторов: один и тот же вид может стоять в обоих лагерях */
export function uniqueKeys(list) {
  const seen = new Set();
  return list.map((x) => {
    let key = x.uuid;
    while (seen.has(key)) key += "+";
    seen.add(key);
    return key;
  });
}

/**
 * Черновик → актёр «Столкновение». Участники столкновения — только враги отряда: за них dnd5e считает опыт.
 * foes: [{uuid, qty, side, solo}]
 * @returns {{members:[{uuid,qty}], allies:[{uuid,qty,solo}], second:[{uuid,qty,solo}], solo:string[]}}
 */
export function packSides(foes, stand) {
  // Один вид дважды в одном лагере — одна строка: иначе при чтении строки не различить
  const live = [];
  for (const f of foes) {
    if (!(f.qty > 0)) continue;
    const same = live.find((x) => x.uuid === f.uuid && x.side === campOf(f));
    if (same) {
      same.qty += f.qty;
      same.solo ||= !!f.solo;
    } else live.push({ uuid: f.uuid, qty: f.qty, side: campOf(f), solo: !!f.solo });
  }
  const hostile = live.filter((f) => isHostile(f, stand));
  const mark = ({ uuid, qty, solo }) => ({ uuid, qty, solo });
  const feud = stand === "none";
  // only — вида нет в первом лагере: сколько бы ГМ ни поставил на листе, все они во втором
  const inFirst = (uuid) => hostile.some((h) => h.uuid === uuid && h.side === "foe");
  // Один вид в обоих лагерях в столкновении — одна строка
  const members = [];
  for (const f of hostile) {
    const same = members.find((m) => m.uuid === f.uuid);
    if (same) same.qty += f.qty;
    else members.push({ uuid: f.uuid, qty: f.qty });
  }
  return {
    members,
    // Кто дерётся за отряд: лежат во флаге, опыта за них нет
    allies: live.filter((f) => !isHostile(f, stand)).map(mark),
    // Отряд ни за кого: кто из врагов стоит во втором лагере
    second: feud ? hostile.filter((f) => f.side === "ally").map((f) => (inFirst(f.uuid) ? mark(f) : { ...mark(f), only: true })) : [],
    solo: hostile.filter((f) => f.solo && !(feud && campOf(f) === "ally")).map((f) => f.uuid)
  };
}

/**
 * Актёр «Столкновение» → лагеря черновика.
 * members: [{uuid, qty}] — участники с листа (ГМ мог поменять число), own — флаг модуля.
 * @returns {{stand:string, list:[{uuid,qty,side,solo}]}}
 */
export function unpackSides(members, own = {}) {
  const stand = standOf(own);
  const [enemyCamp, friendCamp] = stand === "foe" ? ["ally", "foe"] : ["foe", "ally"];
  const second = new Map();
  for (const s of stand === "none" ? own.second ?? [] : []) {
    const had = second.get(s.uuid);
    second.set(s.uuid, had ? { ...had, qty: had.qty + s.qty, solo: had.solo || !!s.solo } : { ...s });
  }
  const list = [];
  for (const m of members) {
    const s = second.get(m.uuid);
    const q2 = s ? (s.only ? m.qty : Math.min(m.qty, s.qty)) : 0;
    if (m.qty - q2 > 0) list.push({ uuid: m.uuid, qty: m.qty - q2, side: enemyCamp, solo: !!own.solo?.includes(m.uuid) });
    if (q2 > 0) list.push({ uuid: m.uuid, qty: q2, side: "ally", solo: !!s.solo });
  }
  for (const a of own.allies ?? []) list.push({ uuid: a.uuid, qty: a.qty, side: friendCamp, solo: !!a.solo });
  return { stand, list };
}
