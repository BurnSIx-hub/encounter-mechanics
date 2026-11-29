/** Библиотека существ: склейка дублей и фильтры. Чистые функции. */

import { dedupeKey } from "./names.mjs";

/**
 * У переведённого существа может не быть английского имени («Стая ползающих рук» из SRD).
 * Если то же русское имя есть у существа с английским — это оно же.
 */
export function resolveKeys(entries) {
  const byRu = new Map();
  for (const e of entries) {
    if (!e.en || e.en === e.name) continue;
    const ru = dedupeKey(e.name);
    const set = byRu.get(ru) ?? new Set();
    set.add(e.key);
    byRu.set(ru, set);
  }
  return entries.map((e) => {
    const twins = e.key?.startsWith("ru:") ? byRu.get(e.key) : null;
    return twins?.size === 1 ? { ...e, key: [...twins][0] } : e;
  });
}

const noArt = (img) => !img || /mystery-man/.test(img);

/**
 * Склейка одинаковых существ.
 * entries: [{uuid,name,source,rules,cr,...}], order: id библиотек по приоритету,
 * prefer: "2024" | "2014" | "order"
 */
export function dedupe(entries, order = [], prefer = "2024") {
  const rank = new Map(order.map((id, i) => [id, i]));
  const score = (e) => (rank.has(e.source) ? rank.get(e.source) : 1e6);
  const better = (a, b) => {
    if (prefer !== "order" && a.rules !== b.rules) {
      if (a.rules === prefer) return true;
      if (b.rules === prefer) return false;
    }
    if (score(a) !== score(b)) return score(a) < score(b);
    return String(a.uuid) < String(b.uuid);
  };
  const map = new Map();
  for (const e of entries) {
    const key = e.key ?? dedupeKey(e.name);
    const cur = map.get(key);
    if (!cur) map.set(key, { ...e, key, twins: 0, habitat: e.habitat ?? [] });
    else {
      const win = better(e, cur) ? e : cur;
      const lose = win === e ? cur : e;
      // Нет арта у победителя — берём у двойника
      const art = noArt(win.img) && !noArt(lose.img) ? { img: lose.img, alt: lose.alt } : {};
      map.set(key, { ...win, ...art, good: win.alignment ? !!win.good : !!(win.good || lose.good), key, twins: cur.twins + 1, habitat: win.habitat?.length ? win.habitat : (lose.habitat ?? []) });
    }
  }
  return [...map.values()];
}

const has = (list) => Array.isArray(list) && list.length > 0;

/**
 * Что можно предлагать.
 * f: {sources:{id:bool}, rules:[], books:[], types:[], sizes:[], habitats:[], anyHabitat, crMin, crMax, blacklist:[key], order, prefer}
 */
export function filterEntries(entries, f = {}) {
  const pre = entries.filter((e) => {
    if (e.cr === null || e.cr === undefined || !Number.isFinite(Number(e.cr))) return false;
    if (f.sources && f.sources[e.source] === false) return false;
    if (has(f.rules) && e.rules && !f.rules.includes(e.rules)) return false;
    if (has(f.books) && !f.books.includes(e.book)) return false;
    return true;
  });
  const black = new Set((f.blacklist ?? []).map((b) => b.key ?? b));
  return dedupe(pre, f.order, f.prefer).filter((e) => {
    if (black.has(e.key)) return false;
    if (f.skipGood && e.good) return false;
    if (Number.isFinite(f.crMin) && e.cr < f.crMin) return false;
    if (Number.isFinite(f.crMax) && e.cr > f.crMax) return false;
    if (has(f.types) && !f.types.includes(e.type)) return false;
    if (has(f.sizes) && !f.sizes.includes(e.size)) return false;
    if (has(f.habitats)) {
      const h = e.habitat ?? [];
      if (!h.length) return f.anyHabitat !== false;
      if (!h.includes("any") && !h.some((x) => f.habitats.includes(x))) return false;
    }
    return true;
  });
}
