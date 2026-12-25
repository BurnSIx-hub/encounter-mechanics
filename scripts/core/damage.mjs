/** Урон врагов за раунд: средние формул, мультиатака, ожидание против цели. */

import { splitName } from "./names.mjs";
import { suits } from "./riders.mjs";

/* ------------------------------ Средние формул ------------------------------ */

/** "2d6 + 4" → {dice: 7, flat: 4}; непонятное → null */
export function averageFormula(formula) {
  const src = String(formula ?? "").replace(/\[[^\]]*\]/g, "").replace(/\s+/g, "").toLowerCase();
  if (!src) return { dice: 0, flat: 0 };
  let i = 0;
  const bad = () => { throw new Error("bad"); };
  const number = () => {
    const m = /^\d+(\.\d+)?/.exec(src.slice(i));
    if (!m) bad();
    i += m[0].length;
    return Number(m[0]);
  };
  const atom = () => {
    if (src[i] === "-") { i++; const v = atom(); return { dice: -v.dice, flat: -v.flat }; }
    if (src[i] === "+") { i++; return atom(); }
    if (src[i] === "(") {
      i++;
      const v = sum();
      if (src[i] !== ")") bad();
      i++;
      if (src[i] === "d") return die(v);
      return v;
    }
    const fn = /^(floor|ceil|round|min|max)\(/.exec(src.slice(i));
    if (fn) {
      i += fn[0].length;
      const args = [sum()];
      while (src[i] === ",") { i++; args.push(sum()); }
      if (src[i] !== ")") bad();
      i++;
      if (args.some((a) => a.dice)) bad();
      return { dice: 0, flat: Math[fn[1]](...args.map((a) => a.flat)) };
    }
    if (src[i] === "d") return die({ dice: 0, flat: 1 });
    const n = { dice: 0, flat: number() };
    return src[i] === "d" ? die(n) : n;
  };
  const die = (n) => {
    if (n.dice) bad();
    i++;
    const faces = number();
    if (/[a-z]/.test(src[i] ?? "")) bad();
    return { dice: n.flat * (faces + 1) / 2, flat: 0 };
  };
  const product = () => {
    let a = atom();
    while (src[i] === "*" || src[i] === "/") {
      const op = src[i++];
      const b = atom();
      if (op === "*") {
        if (a.dice && b.dice) bad();
        const k = b.dice ? a.flat : b.flat;
        const v = b.dice ? b : a;
        a = { dice: v.dice * k, flat: v.flat * k };
      } else {
        if (b.dice || !b.flat) bad();
        a = { dice: a.dice / b.flat, flat: a.flat / b.flat };
      }
    }
    return a;
  };
  const sum = () => {
    let a = product();
    while (src[i] === "+" || src[i] === "-") {
      const op = src[i++] === "+" ? 1 : -1;
      const b = product();
      a = { dice: a.dice + op * b.dice, flat: a.flat + op * b.flat };
    }
    return a;
  };
  try {
    const v = sum();
    return i === src.length && Number.isFinite(v.dice + v.flat) ? v : null;
  } catch {
    return null;
  }
}

/* -------------------------------- Мультиатака ------------------------------- */

const WORD_NUM = {
  одну: 1, один: 1, одна: 1, одно: 1, одной: 1, две: 2, два: 2, двумя: 2, дважды: 2, три: 3, тремя: 3, трижды: 3, четыре: 4,
  пять: 5, шесть: 6, семь: 7, восемь: 8,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, twice: 2, thrice: 3
};
const STOP = new Set(["и", "с", "of", "the", "a", "в", "на"]);

function lcp(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/** Слово текста и слово имени — одно слово в разных падежах */
function sameWord(a, b) {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 3) return false;
  // «Коготь» — «Когтями»: беглая гласная
  const claw = (w) => w.replace(/^когот/, "когт");
  return lcp(claw(a), claw(b)) >= Math.max(3, Math.ceil(min * 0.65));
}

const words = (s) => String(s).toLowerCase().replace(/ё/g, "е").match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * @param {string} html  описание умения «Мультиатака»
 * @param {{id:string, name:string, attack:boolean, melee?:boolean, ranged?:boolean, damaging?:boolean}[]} items
 * @returns {{ok:boolean, routines: {count:number, items:string[]}[][], missing:string[], replace:boolean}}
 */
export function parseMultiattack(html, items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const named = items.map((i) => {
    const { name, en } = splitName(i.name);
    return { id: i.id, variants: [name, en].filter(Boolean).map((n) => words(n).filter((w) => !STOP.has(w))).filter((w) => w.length) };
  });
  const missing = [];
  const findByText = (text) => {
    const ws = words(text).filter((w) => !STOP.has(w));
    for (const n of named) for (const v of n.variants) {
      if (v.length && v.length === ws.length && v.every((w, i) => sameWord(w, ws[i]))) return n.id;
    }
    return null;
  };

  let text = String(html ?? "");
  text = text.replace(/\[\[lookup[^\]]*\]\](\{[^}]*\})?/gi, " существо ");
  text = text.replace(/\[\[\/item\s*([^\]]*)\]\](?:\{([^}]*)\})?/gi, (_, ref, label) => {
    const r = ref.trim().replace(/\s+activity=.*$/i, "");
    let id = null;
    if (r.startsWith(".")) id = byId.has(r.slice(1)) ? r.slice(1) : null;
    else if (/Item\.([A-Za-z0-9]{16})/.test(r)) { const x = /Item\.([A-Za-z0-9]{16})/.exec(r)[1]; id = byId.has(x) ? x : null; }
    else if (r) id = findByText(r.replace(/^["']|["']$/g, ""));
    id ??= label ? findByText(label) : null;
    return id ? ` \u27e6${id}\u27e7 ` : ` ${label ?? r} `;
  });
  text = text.replace(/@\w+\[[^\]]*\](?:\{([^}]*)\})?/g, (_, l) => ` ${l ?? "заклинание"} `)
    .replace(/&amp;Reference\[[^\]]*\](?:\{([^}]*)\})?/g, (_, l) => ` ${l ?? ""} `)
    .replace(/<\/(p|li|div)>/gi, ". ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ");

  const routines = [];
  let replace = false;
  for (const raw of text.split(/[.!?;]+(?:\s+|(?=\p{Lu}))/u)) {
    const s = raw.toLowerCase().replace(/ё/g, "е");
    if (!s.trim()) continue;
    let line = raw;
    const sub = s.search(/замен|вместо|replace|in place of|instead/);
    if (sub >= 0) {
      replace = true;
      // «три атаки Щупальцем, каждую из которых можно заменить Броском» — берём то, что до замены
      const cut = raw.slice(0, sub).lastIndexOf(",");
      if (cut < 0 || !/атак|attack/i.test(raw.slice(0, cut))) continue;
      line = raw.slice(0, cut);
    }
    if (!/атак|соверша|использ|наносит|удар|attack|makes|uses|strikes/.test(s)) continue;
    const alt = /^\s*(или|либо|кроме того, в|alternatively|or )/.test(s);
    const [steps, ...others] = parseSentence(line, named, items, missing);
    if (!steps?.length) continue;
    if (others.length && !routines.length) { routines.push(steps, ...others); continue; }
    if (!routines.length || alt) routines.push(steps, ...others);
    else if (/^\s*(затем|также|then|also|he then|it then)/.test(s) || /использует|uses/.test(s)) routines.at(-1).push(...steps);
  }
  const bad = !routines.length || routines.some((r) => r.some((st) => !st.items.length));
  return { ok: !bad, routines: bad ? [] : routines, missing, replace };
}

function parseSentence(raw, named, items, missing) {
  // Поток: число, предмет, «или», «и/запятая», «использует», «любой атакой»
  const toks = [];
  const re = /\u27e6([^\u27e7]+)\u27e7|[\p{L}\p{N}]+|,|:/gu;
  let m;
  while ((m = re.exec(raw))) toks.push(m[1] ? { item: m[1] } : { w: m[0].toLowerCase().replace(/ё/g, "е") });
  const out = [];
  // Всё до сказуемого — имя существа
  const verb = toks.findIndex((t) => t.item || t.w in WORD_NUM || /^(соверш|дела|использ|атак|нанос|имеет|может|make|use|attack|strike|can)/.test(t.w));
  for (let i = Math.max(0, verb); i < toks.length; i++) {
    const t = toks[i];
    if (t.item) { out.push(t); continue; }
    // Имя предмета обычным текстом: берём самое длинное совпадение
    let best = null;
    for (const n of named) for (const v of n.variants) {
      if (v.length === 1 && v[0].length < 3) continue;
      let k = 0, j = i;
      while (k < v.length && j < toks.length && toks[j].w) {
        if (sameWord(v[k], toks[j].w)) { k++; j++; } else if (k && STOP.has(toks[j].w)) j++; else break;
      }
      const score = k === v.length ? v.join("").length : 0;
      if (score && (!best || score > best.score)) best = { id: n.id, end: j, score };
    }
    const nextAttack = /^атак|^attack/.test(t.w);
    if (best && !nextAttack && !(t.w in WORD_NUM)) { out.push({ item: best.id }); i = best.end - 1; continue; }
    if (t.w in WORD_NUM) out.push({ num: WORD_NUM[t.w] });
    else if (/^\d+$/.test(t.w) && /^(атак|раз|attack|time)/.test(toks[i + 1]?.w ?? "")) out.push({ num: Number(t.w) });
    else if (t.w === "или" || t.w === "либо" || t.w === "or") out.push({ or: true });
    else if (t.w === ":") out.push({ colon: true });
    else if (t.w === "и" || t.w === "and" || t.w === "," || t.w === "а") out.push({ and: true });
    else if (/^использ|^uses?$|^сотвор|^casts?$|^примен/.test(t.w)) out.push({ use: true });
    else if (/^рукопашн|^melee/.test(t.w)) out.push({ kind: "melee" });
    else if (/^дальнобойн|^ranged/.test(t.w)) out.push({ kind: "ranged" });
    else if (/^атак|^attack/.test(t.w)) out.push({ atk: true });
  }

  let steps = [];
  let cur = null, joiner = null, kind = null, pendingUse = false;
  const open = (count, use = false) => { cur = { count, items: [], use, kind: null, alt: joiner === "or" }; steps.push(cur); };
  for (const t of out) {
    if (t.num) { open(t.num); joiner = null; pendingUse = false; }
    else if (t.colon) { if (cur && !cur.items.length) cur.list = true; }
    else if (t.kind) { kind = t.kind; if (cur && !cur.items.length) cur.kind = kind; }
    else if (t.use) { pendingUse = true; joiner = null; }
    else if (t.or) joiner = "or";
    else if (t.and) joiner = joiner === "or" ? "or" : "and";
    else if (t.item) {
      if (pendingUse && cur?.items.length && joiner !== "or") { open(1, true); cur.items.push(t.item); }
      else if (!cur) { open(1, pendingUse); cur.items.push(t.item); }
      // «две атаки: Укусом и Когтями» — по одной каждой
      else if (cur.list && cur.items.length && joiner === "and" && cur.listed < cur.count) {
        cur.listed++;
        (cur.more ??= []).push(t.item);
      } else if (!cur.items.length || joiner === "or") { cur.items.push(t.item); cur.listed ??= 1; }
      else if (joiner === "and") {
        // «две атаки Когтями, Укусом или Хвостом» — перечень вариантов
        const rest = out.slice(out.indexOf(t) + 1);
        const nextBreak = rest.findIndex((x) => x.num || x.use);
        const tail = nextBreak < 0 ? rest : rest.slice(0, nextBreak);
        if (tail.some((x) => x.or)) cur.items.push(t.item);
        else { open(1); cur.items.push(t.item); }
      } else cur.items.push(t.item);
      joiner = null;
      pendingUse = false;
    }
  }
  // «три атаки: одну Укусом и две Когтями» — первое число лишь итог
  if (steps.length > 1 && !steps[0].items.length) {
    const rest = steps.slice(1).reduce((n, s) => n + s.count, 0);
    if (rest === steps[0].count || steps[0].list) steps = steps.slice(1);
  }
  steps = steps.flatMap((s) => {
    if (!s.more || s.listed !== s.count) return [s];
    return [{ ...s, count: 1 }, ...s.more.map((id) => ({ ...s, count: 1, items: [id], alt: false }))];
  });
  for (const s of steps) {
    if (s.items.length) continue;
    // «две атаки» без названия — любая подходящая
    const pool = items.filter((i) => i.attack && (s.kind === "melee" ? i.melee !== false : s.kind === "ranged" ? i.ranged !== false : true));
    // «цепом», а предмет зовётся «Цеп с железным черепом»
    const ws = words(raw);
    const part = named.filter((n) => pool.some((i) => i.id === n.id) && n.variants.some((v) => v[0].length > 2 && ws.some((w) => sameWord(w, v[0]))));
    if (part.length) s.items = part.map((n) => n.id);
    else if (pool.length) { s.items = pool.map((i) => i.id); s.any = true; } else missing.push(raw.trim().slice(0, 120));
  }
  // «две атаки дубиной или две безоружные» — это выбор, а не сумма
  const groups = [];
  for (const s of steps) {
    if (!groups.length || (s.alt && s !== steps[0])) groups.push([]);
    groups.at(-1).push({ count: s.count, items: s.items, any: !!s.any, use: !!s.use });
  }
  return groups;
}

/* --------------------------------- Снаряды --------------------------------- */

/** Заклинания, чьи снаряды можно послать в одну цель: в данных dnd5e число снарядов записано по-разному или не записано */
const PROJECTILES = [
  { id: "magic-missile", re: /magic missile|волшебн\S+ стрел/i, die: 2.5, count: (o) => 2 + o.level },
  { id: "scorching-ray", re: /scorching ray|(опаляющ|палящ)\S+ луч/i, die: 7, count: (o) => 1 + o.level },
  { id: "eldritch-blast", re: /eldritch blast|мистическ\S+ заряд|потусторонн\S+ разряд/i, die: 5.5, count: (o) => 1 + o.cantrip }
];

/** o: {level — круг сотворения, cantrip — прибавка заговора, dice — средние костей; снаряды, сидящие в формуле, не множим}; не снаряды → 0 */
export function projectileCount(identifier, name, o) {
  const p = PROJECTILES.find((x) => x.id === identifier) ?? PROJECTILES.find((x) => x.re.test(name ?? ""));
  if (!p) return 0;
  return Math.max(1, p.count(o) / Math.max(1, (o.dice ?? p.die) / p.die));
}

/* ------------------------------ Удар по цели ------------------------------- */

const clampHit = (p) => Math.max(0.05, Math.min(0.95, p));
export const hitChance = (toHit, ac) => clampHit((21 + toHit - ac) / 20);
export const saveChance = (bonus, dc) => Math.max(0, Math.min(1, (21 + bonus - dc) / 20));

/** Несколько источников одного и того же: доля случаев, когда действует хоть один */
export const anyOf = (...w) => 1 - w.reduce((n, x) => n * (1 - Math.max(0, Math.min(1, x || 0))), 1);

/** Доли бросков с преимуществом и с помехой; когда есть и то и другое — бросок обычный */
function rollMix(adv, dis) {
  const a = adv * (1 - dis), d = dis * (1 - adv);
  return { a, d, n: 1 - a - d };
}

const weight = (map, t) => Math.max(map?.[t] ?? 0, map?.all ?? 0);

/** Цель может нести доли: drW/diW — сопротивление и иммунитет, которые действуют часть боя */
function typeFactor(types, target) {
  if (!types?.length) return 1 - 0.5 * (target.drW?.all ?? 0);
  const one = (t) => {
    if (target.di?.includes(t)) return 0;
    const res = target.dr?.includes(t) ? 0.5 : 1 - 0.5 * weight(target.drW, t);
    return res * (1 - weight(target.diW, t)) * (target.dv?.includes(t) ? 2 : 1);
  };
  return Math.max(...types.map(one));
}

function rollDamage(act, target) {
  let dice = 0, flat = 0;
  for (const d of act.damage ?? []) {
    const f = typeFactor(d.types, target);
    dice += d.dice * f;
    flat += d.flat * f;
  }
  return { dice, avg: dice + flat };
}

/** Одна активность против цели: ожидание и «всё попало». act.only — по каким видам существ она действует («только по великанам»), target.creature — вид цели */
export function activityDamage(act, target) {
  if (!suits(act.only, target.creature)) return { expected: 0, full: 0, p: 0 };
  const v = singleHit(act, target);
  return act.times > 1 ? { ...v, expected: v.expected * act.times, full: v.full * act.times } : v;
}

/**
 * Атака: act.adv / act.dis — доля своих бросков с преимуществом и помехой, act.melee === false — дальнобойная.
 * Цель: grantAdv / grantDis / grantAdvMelee / grantDisRanged, grantAtk (бонус к броскам по ней), critMelee.
 * Спасбросок: saveAdv / saveDis / saveAuto по характеристикам (или all), magicRes против act.spell.
 */
function singleHit(act, target) {
  const { dice, avg } = rollDamage(act, target);
  if (act.kind === "attack") {
    const p = hitChance(act.toHit + (target.grantAtk ?? 0), target.ac);
    const ranged = act.melee === false;
    const m = rollMix(anyOf(act.adv, target.grantAdv, ranged ? 0 : target.grantAdvMelee), anyOf(act.dis, target.grantDis, ranged ? target.grantDisRanged : 0));
    const hit = m.a * (1 - (1 - p) ** 2) + m.d * p * p + m.n * p;
    const crit = m.a * 0.0975 + m.d * 0.0025 + m.n * 0.05;
    // Парализованного в упор бьют критом
    const sure = ranged ? 0 : (target.critMelee ?? 0);
    // n20 — шанс, что на кубике выпало 20: от него довески «только при 20»
    return { expected: hit * avg + (crit + sure * Math.max(0, hit - crit)) * dice, full: avg, p: hit, n20: Math.min(crit, hit) };
  }
  if (act.kind === "save") {
    const bonus = target.saves?.[act.ability] ?? 0;
    const base = saveChance(bonus, act.dc);
    const m = rollMix(
      anyOf(target.saveAdv?.[act.ability], target.saveAdv?.all, act.spell && target.magicRes ? 1 : 0),
      anyOf(target.saveDis?.[act.ability], target.saveDis?.all)
    );
    const pass = (m.a * (1 - (1 - base) ** 2) + m.d * base * base + m.n * base) * (1 - weight(target.saveAuto, act.ability));
    const onPass = act.onSave === "half" ? 0.5 : act.onSave === "full" ? 1 : 0;
    return { expected: avg * (1 - pass + pass * onPass), full: avg, p: 1 - pass };
  }
  return { expected: avg, full: avg, p: 1 };
}

/** Шанс, что цель провалит спасбросок: для помех без урона */
export function failChance(ability, dc, target, spell = false) {
  return singleHit({ kind: "save", ability, dc, spell, onSave: "none", damage: [{ dice: 0, flat: 1, types: [] }] }, { ...target, drW: null }).p;
}

const ZERO = { expected: 0, full: 0, any: 0 };
const best = (list) => list.reduce((a, b) => (b.expected > a.expected ? b : a), ZERO);

/**
 * Довесок «только при 20 на кубике» (act.n20): p — шанс за один удар, hit — урон, expected — средний за удар.
 * «Умирает» записано уроном 999 — в среднем это не больше хитов цели
 */
function rareDamage(act, target, n20) {
  const v = activityDamage(act, target);
  // Спасбросок с половиной урона — средним: такой довесок ложится при любой двадцатке
  const whole = !(v.expected > v.p * v.full + 1e-9);
  const p = whole ? n20 * v.p : n20, hit = whole ? v.full : v.expected;
  return { p, hit, expected: p * Math.min(hit, target.hp > 0 ? target.hp : Infinity) };
}

/** Предмет целиком: атака + довески на попадании (яд и т. п.); any — шанс, что удар достанет цель */
export function itemDamage(item, target) {
  const main = item.acts.filter((a) => !a.rider);
  const riders = item.acts.filter((a) => a.rider);
  const top = best(main.map((a) => ({ ...activityDamage(a, target), kind: a.kind, times: a.times ?? 1 })));
  const weapon = top.kind === "attack" && !main.some((a) => a.spell);
  if (top.kind !== "attack") return { ...top, any: 0, weapon: false };
  const p = top.p;
  let { expected, full } = top;
  for (const r of riders) {
    // Во «всё попало» двадцатки нет, как нет и критов
    if (r.n20) { expected += rareDamage(r, target, top.n20).expected; continue; }
    const v = activityDamage(r, target);
    expected += p * v.expected;
    full += v.full;
  }
  return { expected, full, p, any: 1 - (1 - p) ** top.times, weapon };
}

/** Довесок раз в ход (скрытая атака): нужен хоть один попавший удар */
function onceDamage(enemy, target) {
  let avg = 0;
  for (const o of enemy.once ?? []) avg += rollDamage(o, target).avg * (o.w ?? 1);
  return avg;
}

/** Все ходы за действие: одиночные умения и связки мультиатаки */
function mainOptions(enemy, target) {
  const byId = new Map(enemy.items.map((i) => [i.id, i]));
  const val = (i) => itemDamage(i, target);
  const options = enemy.items.filter((i) => i.timing === "action").map((i) => ({ ...val(i), pool: i.pool, persist: !!i.persist, item: i }));
  for (const r of enemy.multi?.routines ?? []) {
    let e = 0, f = 0, miss = 1;
    for (const s of r) {
      const v = best(s.items.map((id) => byId.get(id)).filter(Boolean).map(val));
      e += s.count * v.expected;
      f += s.count * v.full;
      miss *= (1 - (v.any ?? 0)) ** s.count;
    }
    options.push({ expected: e, full: f, any: 1 - miss, pool: null });
  }
  // Лишняя атака оружием от ускорения: лучший одиночный удар
  const single = best(enemy.items.filter((i) => i.timing === "action").map(val).filter((v) => v.weapon));
  return { options, single, val };
}

/**
 * Урон врага за раунд по одной цели.
 * enemy: {items:[{id,name,timing,cost,acts}], multi:{routines}|null, legendary:number,
 *         scale — доля боя, когда он вообще действует, extra — доля раундов с лишней атакой, once — довески раз в ход}
 */
export function enemyRound(enemy, target) {
  const { options, single, val } = mainOptions(enemy, target);
  const once = onceDamage(enemy, target);
  const withOnce = options.map((o) => ({ ...o, expected: o.expected + o.any * once, full: o.full + (o.any > 0 ? once : 0) }));
  const main = best(withOnce);
  const bonus = best(enemy.items.filter((i) => i.timing === "bonus").map(val));
  let leg = ZERO;
  if (enemy.legendary) {
    // Очки легендарных действий тратим на самое выгодное; остаток — на то, что влезет
    const list = enemy.items.filter((i) => i.timing === "legendary").map((i) => ({ ...val(i), cost: Math.max(1, i.cost || 1) }));
    const dp = [ZERO];
    for (let k = 1; k <= enemy.legendary; k++) {
      dp[k] = dp[k - 1];
      for (const o of list) if (o.cost <= k && dp[k - o.cost].expected + o.expected > dp[k].expected) {
        dp[k] = { expected: dp[k - o.cost].expected + o.expected, full: dp[k - o.cost].full + o.full };
      }
    }
    leg = dp[enemy.legendary];
  }
  const extra = enemy.extra ?? 0;
  return {
    expected: (main.expected + bonus.expected + leg.expected + extra * single.expected) * (enemy.scale ?? 1),
    full: main.full + bonus.full + leg.full + (extra > 0 ? single.full : 0)
  };
}

/* ------------------------------- Ход по цели -------------------------------- */

/** Сколько целей накроет область: мест никто не знает, берём осторожно */
export function areaTargets(area, pool, aura = false) {
  if (aura) return pool;
  const s = Number(area?.size) || 0;
  const t = area?.type ?? "";
  if (t === "line" || t === "wall" || t === "ray") return Math.min(2, pool);
  if (t === "cone") return Math.min(s <= 15 ? 2 : s <= 30 ? 3 : 4, pool);
  return Math.min(s <= 10 ? 2 : s <= 20 ? 3 : 4, pool);
}

/**
 * Предмет как удары для боя по ходам: n ударов, каждый с шансом p даёт hit, иначе miss.
 * Ожидание то же, что у itemDamage; крит и довески на попадании сидят в hit, а довески «только при 20» — отдельно в rare: [{p, hit}].
 * @returns {{n:number, p:number, hit:number, miss:number, attack:boolean, expected:number, area:object|null, targets:number, rare?:object[]}|null}
 */
export function itemStrikes(item, target) {
  const main = item.acts.filter((a) => !a.rider);
  let top = null;
  for (const a of main) {
    const v = activityDamage(a, target);
    if (!top || v.expected > top.v.expected) top = { a, v };
  }
  if (!top || !(top.v.expected > 0)) return null;
  const n = top.a.times > 1 ? top.a.times : 1;
  const per = top.v.expected / n, full = top.v.full / n, p = top.v.p;
  const area = top.a.area ?? null, targets = Math.max(1, top.a.targets || 1);
  if (top.a.kind === "attack") {
    let hit = p > 0 ? per / p : 0;
    const riders = item.acts.filter((x) => x.rider);
    for (const r of riders) if (!r.n20) hit += activityDamage(r, target).expected;
    const rare = riders.filter((r) => r.n20).map((r) => rareDamage(r, target, top.v.n20)).filter((x) => x.expected > 0);
    return { n, p, hit, miss: 0, attack: true, expected: n * (p * hit + rare.reduce((s, x) => s + x.expected, 0)), area, targets, ...(rare.length ? { rare } : {}) };
  }
  const miss = p < 1 ? Math.max(0, (per - p * full) / (1 - p)) : 0;
  return { n, p, hit: full, miss, attack: false, expected: n * per, area, targets };
}

const sumOf = (strikes) => strikes.reduce((n, s) => n + s.expected, 0);

/**
 * Что существо может сделать по цели за свой ход — для боя по ходам.
 * main / bonus — варианты по убыванию ожидания (у части — запас pool), leg — легендарные за раунд,
 * single — лучший одиночный удар оружием (лишняя атака от ускорения), once — довесок раз в ход при попадании.
 * Вариант: {item, strikes, pool, expected, area, targets}; у длящегося ещё persist — {mode, rounds, conc, again: [{item, s}]}.
 */
export function turnMenu(enemy, target) {
  const byId = new Map(enemy.items.map((i) => [i.id, i]));
  const memo = new Map();
  const S = (i) => {
    if (!memo.has(i)) memo.set(i, itemStrikes(i, target));
    return memo.get(i);
  };
  const one = (i) => {
    const s = S(i);
    if (i.persist?.mode === "summon") return i.summon ? { item: i, strikes: [], pool: i.pool ?? null, expected: 0, area: null, targets: 1, persist: { ...i.persist, again: [] }, summon: i.summon } : null;
    if (i.persist) {
      // Длящееся: сотворение — даже без урона сразу, потом бьёт само или за действие
      const again = i.persist.again.map((g) => ({ item: g, s: S(g) })).filter((x) => x.s);
      if (!again.length) return s ? { item: i, strikes: [s], pool: i.pool ?? null, expected: s.expected, area: s.area, targets: s.targets } : null;
      return { item: i, strikes: s ? [s] : [], pool: i.pool ?? null, expected: s?.expected ?? 0, area: s?.area ?? null, targets: s?.targets ?? 1, persist: { ...i.persist, again } };
    }
    return s ? { item: i, strikes: [s], pool: i.pool ?? null, expected: s.expected, area: s.area, targets: s.targets } : null;
  };
  const main = enemy.items.filter((i) => i.timing === "action").map(one).filter(Boolean);
  for (const r of enemy.multi?.routines ?? []) {
    const strikes = [];
    for (const st of r) {
      const list = st.items.map((id) => byId.get(id)).filter(Boolean).map(S).filter(Boolean);
      if (!list.length) continue;
      const b = list.reduce((a, c) => (c.expected > a.expected ? c : a));
      // Связка мультиатаки бьёт одну цель
      strikes.push({ ...b, n: b.n * st.count, expected: b.expected * st.count, area: null, targets: 1 });
    }
    if (strikes.length) main.push({ strikes, pool: null, expected: sumOf(strikes), area: null, targets: 1 });
  }
  const bonus = enemy.items.filter((i) => i.timing === "bonus").map(one).filter(Boolean);
  const byValue = (a, b) => b.expected - a.expected;
  main.sort(byValue);
  bonus.sort(byValue);
  // Легендарные: очки на самое выгодное за раунд, как в enemyRound
  let leg = [];
  if (enemy.legendary) {
    const list = enemy.items.filter((i) => i.timing === "legendary").map((i) => ({ s: S(i), cost: Math.max(1, i.cost || 1) })).filter((x) => x.s);
    const dp = [{ v: 0, picks: [] }];
    for (let k = 1; k <= enemy.legendary; k++) {
      dp[k] = dp[k - 1];
      for (const o of list) if (o.cost <= k && dp[k - o.cost].v + o.s.expected > dp[k].v) dp[k] = { v: dp[k - o.cost].v + o.s.expected, picks: [...dp[k - o.cost].picks, o.s] };
    }
    leg = dp[enemy.legendary].picks.map((s) => ({ ...s, area: null, targets: 1 }));
  }
  const weapons = enemy.items.filter((i) => i.timing === "action" && i.weapon && !i.persist).map(S).filter((s) => s?.attack);
  const single = weapons.length ? weapons.reduce((a, c) => (c.expected > a.expected ? c : a)) : null;
  return { main, bonus, leg, single, once: onceDamage(enemy, target), scale: enemy.scale ?? 1, extra: enemy.extra ?? 0 };
}

const ANYONE = { ac: 10 };

/** Нечем атаковать: за свой ход — ни удара, ни длящегося заклинания, ни призыва; кончившийся запас не считается */
export function noAttacks(enemy) {
  if (!enemy?.items) return true;
  const m = turnMenu(enemy, ANYONE);
  return !m.leg.length && ![...m.main, ...m.bonus].some((o) => (o.expected > 0 || o.persist) && (!o.pool || o.pool.n > 0));
}

/** Скольких накрывает умение, когда вокруг pool целей; repeat — зона, что держится: из неё выходят */
function spreadOf(item, pool, repeat = false) {
  if (!(pool > 1)) return 1;
  const a = item.acts.find((x) => !x.rider && (x.area || x.targets > 1));
  if (!a) return 1;
  if (!a.area) return Math.min(a.targets, pool);
  const n = areaTargets(a.area, pool);
  return repeat && a.area.type !== "radius" ? Math.max(1, n - 1) : n;
}

/**
 * Длящиеся за бой из rounds раундов: первый удар и повторы, за вычетом того, что заняло бы их место.
 * Концентрация одна — все длящиеся на ней делят один запас. idle — концентрацию заняло содействие
 */
function persistOptions(enemy, target, rounds, free, pool = 1) {
  const out = [];
  for (const i of enemy.items) {
    if (!i.persist || i.idle || !(i.timing === "action" || i.timing === "bonus")) continue;
    if (i.pool && !(i.pool.n > 0)) continue;
    const p = i.persist;
    if (p.mode === "summon") {
      // Призванные бьют сами с того же раунда
      const per = i.summon ? i.summon.count * enemyRound({ ...i.summon.enemy, scale: 1 }, target).expected : 0;
      out.push({ timing: i.timing, pool: { key: p.conc ? "persist.conc" : `persist.${i.id}`, n: 1 }, v: per * Math.min(rounds, p.rounds) * (p.conc ? 0.8 : 1) });
      continue;
    }
    const first = i.acts.length ? itemDamage(i, target).expected * spreadOf(i, pool) : 0;
    const again = p.again.map((g) => itemDamage(g, target).expected * spreadOf(g, pool, p.mode === "auto"));
    const per = p.mode === "auto" ? again.reduce((n, x) => n + x, 0) : Math.max(0, Math.max(0, ...again) - (p.mode === "bonus" ? free.bonus : free.main));
    const later = Math.max(0, Math.min(rounds, p.rounds) - (p.mode === "auto" && !i.acts.length ? 0 : 1));
    out.push({ timing: i.timing, pool: { key: p.conc ? "persist.conc" : `persist.${i.id}`, n: 1 }, v: first + per * later * (p.conc ? 0.8 : 1) });
  }
  return out;
}

/**
 * Урон существа за несколько раундов: ячейки и «раз в день» кончаются.
 * pool — сколько вокруг целей: площадь и несколько целей считаются суммой по всем (для урона стороны целиком)
 */
export function enemySustained(enemy, target, rounds = 3, { pool = 1 } = {}) {
  const { options: all, single, val } = mainOptions(enemy, target);
  const options = all.filter((o) => !o.persist);
  const once = onceDamage(enemy, target);
  const spend = (list) => {
    const left = new Map();
    list.sort((a, b) => b.v - a.v);
    let total = 0, r = rounds;
    for (const o of list) {
      if (r <= 0 || o.v <= 0) break;
      let n = r;
      if (o.pool) {
        const rest = left.get(o.pool.key) ?? o.pool.n;
        n = Math.min(r, rest);
        left.set(o.pool.key, rest - n);
      }
      total += n * o.v;
      r -= n;
    }
    return total;
  };
  const bonusList = enemy.items.filter((i) => i.timing === "bonus" && !i.persist).map((i) => ({ pool: i.pool, v: val(i).expected * spreadOf(i, pool) }));
  const free = (list) => list.reduce((n, o) => (o.pool ? n : Math.max(n, o.v)), 0);
  const mainList = options.map((o) => ({ pool: o.pool, v: o.expected * (o.item ? spreadOf(o.item, pool) : 1) + o.any * once }));
  const persist = persistOptions(enemy, target, rounds, { main: free(mainList), bonus: free(bonusList) }, pool);
  const main = spend([...mainList, ...persist.filter((o) => o.timing === "action")]);
  const bonus = spend([...bonusList, ...persist.filter((o) => o.timing === "bonus")]);
  const only = { ...enemy, items: enemy.items.filter((i) => i.timing === "legendary"), multi: null, scale: 1, extra: 0, once: null };
  const total = main + bonus + rounds * enemyRound(only, target).expected + rounds * (enemy.extra ?? 0) * single.expected;
  return total * (enemy.scale ?? 1);
}

/** Сколько раундов длится обычный бой */
export const FIGHT_ROUNDS = 3;

/**
 * Что даст союзник: какую долю хитов врагов снимет и какую долю ударов примет на себя.
 * foes, allies: [{qty, enemy:{items, multi, legendary, body}}]; full — союзники с полными хитами.
 * @returns {{dealt:number, taken:number, damage:number, hp:number}|null} доли 0–1; null — считать не из чего
 */
export function allyShare(foes, allies, partySize, { full = false, rounds = FIGHT_ROUNDS } = {}) {
  const ok = (x) => x.enemy?.body && x.qty > 0;
  const F = foes.filter(ok), A = allies.filter(ok);
  if (!F.length || !A.length || F.length < foes.length || A.length < allies.length) return null;
  const hp = F.reduce((n, f) => n + f.qty * f.enemy.body.hp, 0);
  if (!(hp > 0)) return null;
  const heads = partySize + A.reduce((n, a) => n + a.qty, 0);
  let damage = 0, taken = 0;
  for (const a of A) {
    const own = full ? a.enemy.body.hp : a.enemy.body.hpNow;
    // Удары по каждому виду врагов — по его доле хитов; с нуля хитов не бьют и не прикрывают
    if (own <= 0) continue;
    const hit = F.reduce((n, f) => n + enemySustained(a.enemy, f.enemy.body, rounds) * f.qty * f.enemy.body.hp / hp, 0);
    const incoming = F.reduce((n, f) => n + f.qty * enemySustained(f.enemy, a.enemy.body, rounds), 0);
    const aimed = incoming / heads;
    damage += a.qty * hit * (aimed > 0 ? Math.min(1, own / aimed) : 1);
    taken += a.qty * (incoming > 0 ? Math.min(own, aimed) / incoming : 1 / heads);
  }
  return { dealt: Math.min(1, damage / hp), taken: Math.min(1, taken), damage, hp };
}

/**
 * Отряд ни за кого: два лагеря бьют и отряд, и друг друга. Какую долю своей угрозы отряду каждый лагерь теряет в этой драке.
 * one, two: [{qty, enemy}]. Цели выбираются по головам, поэтому на чужой лагерь уходит лишь часть ударов — остальное достаётся отряду.
 * @returns {{one:{dealt:number, taken:number}, two:{dealt:number, taken:number}}|null} доли 0–1; null — считать не из чего
 */
export function feudShare(one, two, partySize, opts = {}) {
  const a = allyShare(one, two, partySize, opts), b = allyShare(two, one, partySize, opts);
  if (!a || !b) return null;
  const heads = (list) => list.reduce((n, x) => n + x.qty, 0);
  const n1 = heads(one), n2 = heads(two);
  return {
    one: { dealt: a.dealt * n1 / (n1 + partySize), taken: a.taken },
    two: { dealt: b.dealt * n2 / (n2 + partySize), taken: b.taken }
  };
}

/**
 * Все враги бьют одного. Для каждого персонажа — ожидание, «всё попало» и хватит ли кого-то одного.
 * foes: [{name, qty, enemy}], targets: [{name, hp, ac, saves, dr, di, dv}]
 */
export function oneShotCheck(foes, targets) {
  return targets.map((t) => {
    let expected = 0, full = 0, solo = null;
    for (const f of foes) {
      if (!f.enemy || !f.qty) continue;
      const r = enemyRound(f.enemy, t);
      expected += f.qty * r.expected;
      full += f.qty * r.full;
      if (r.expected >= t.hp && (!solo || r.expected > solo.expected)) solo = { name: f.name, expected: r.expected };
    }
    const down = t.hp <= 0;
    return { ...t, expected, full, solo, down, kill: !down && expected >= t.hp, maybe: !down && expected < t.hp && full >= t.hp };
  });
}
