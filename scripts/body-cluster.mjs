/**
 * Босс из тел («Скопление тел»): тела отрываются на быстром ходу и ползут обратно.
 * Перенесено из main.mjs без изменений в механике.
 */

export const MODULE_ID = "encounter-mechanics";
export const BODY_FLAG = "bodyClusterBody";
export const BOSS_FLAG = "bodyClusterBoss";

const tokenMoveStarts = new Map();

/** Окно перерисовывает вкладку босса */
let refresh = () => {};
export function setRefresh(fn) {
  refresh = fn;
}

const DEFAULT_SETTINGS = {
  bodyActorName: "Detached Body",
  hpPerBody: 10,
  initialBodies: 20,
  shedFormula: "1d4+1",
  autoShedOnFastMove: true,
  fastMoveDistance: 6,
  bodySpeed: 3,
  returnDistance: 1,
  healOnReturn: true
};

const BODY_ACTIVITY_IDS = {
  cling: "bodyClingAct0001",
  dragDown: "bodyDragDown0001"
};

const BODY_ICONS = {
  cling: "modules/fifthpendium/assets/icons/abilities/warlock/eldritch-hand-boot-grasp-blue.webp",
  crawlingReturn: "modules/fifthpendium/assets/icons/abilities/barbarian/foot-movement-red.webp",
  dragDown: "modules/fifthpendium/assets/icons/abilities/barbarian/bola-foot-restrained.webp",
  pileInstinct: "modules/fifthpendium/assets/icons/abilities/barbarian/rage-beast-teeth.webp"
};

const BODY_ACTOR_IMAGE = `modules/${MODULE_ID}/assets/body-subjects/HPillar1.webp`;
const BODY_TOKEN_WILDCARD = `modules/${MODULE_ID}/assets/body-tokens/HPillar*.webp`;
const BODY_TOKEN_IMAGES = [
  `modules/${MODULE_ID}/assets/body-tokens/HPillar1.webp`,
  `modules/${MODULE_ID}/assets/body-tokens/HPillar2.webp`,
  `modules/${MODULE_ID}/assets/body-tokens/HPillar3.webp`
];
const BODY_TOKEN_TEXTURE_SCALE = 2;
const BODY_TOKEN_RING_SUBJECT_SCALE = 2;
const BODY_HP = 44;
const i18n = (key, data) => {
  const full = `${MODULE_ID}.${key}`;
  return data ? game.i18n.format(full, data) : game.i18n.localize(full);
};

const getProperty = foundry.utils.getProperty;
const setProperty = foundry.utils.setProperty;
const duplicate = foundry.utils.duplicate;

export function setting(key) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch (error) {
    console.warn(`${MODULE_ID} | Setting ${key} is not registered yet; using default.`, error);
    return DEFAULT_SETTINGS[key];
  }
}

function registerSetting(key, data) {
  game.settings.register(MODULE_ID, key, {
    scope: "world",
    config: true,
    ...data
  });
}

export function selectedToken() {
  return canvas?.tokens?.controlled?.[0] ?? null;
}

function allSceneTokens() {
  return canvas?.tokens?.placeables ?? [];
}

function tokenDistance(a, b) {
  const dx = (a.center?.x ?? (a.document.x + canvas.grid.size / 2)) - (b.center?.x ?? (b.document.x + canvas.grid.size / 2));
  const dy = (a.center?.y ?? (a.document.y + canvas.grid.size / 2)) - (b.center?.y ?? (b.document.y + canvas.grid.size / 2));
  return Math.hypot(dx, dy);
}

export function gridSize() {
  return canvas?.grid?.size || canvas?.scene?.grid?.size || 100;
}

function randomBodyTokenImage() {
  return BODY_TOKEN_IMAGES[Math.floor(Math.random() * BODY_TOKEN_IMAGES.length)];
}

export function defaultBodyActorName() {
  const configured = String(setting("bodyActorName") || "").trim();
  if (!configured || configured === DEFAULT_SETTINGS.bodyActorName) return i18n("DefaultBody.ActorName");
  return configured;
}

function bodyActorNameCandidates() {
  return [...new Set([
    defaultBodyActorName(),
    String(setting("bodyActorName") || "").trim(),
    i18n("DefaultBody.ActorName"),
    DEFAULT_SETTINGS.bodyActorName
  ].filter(Boolean))];
}

function findBodyActor() {
  return bodyActorNameCandidates().map((name) => game.actors.getName(name)).find(Boolean) ?? null;
}

function applyDefaultBodyTokenVisuals(tokenData) {
  tokenData.randomImg = true;
  setProperty(tokenData, "texture.src", randomBodyTokenImage());
  setProperty(tokenData, "texture.scaleX", BODY_TOKEN_TEXTURE_SCALE);
  setProperty(tokenData, "texture.scaleY", BODY_TOKEN_TEXTURE_SCALE);
  setProperty(tokenData, "ring.enabled", true);
  setProperty(tokenData, "ring.subject.scale", BODY_TOKEN_RING_SUBJECT_SCALE);
  return tokenData;
}

export function getHp(actor) {
  const hp = getProperty(actor, "system.attributes.hp");
  if (!hp || typeof hp !== "object") return null;
  const value = Number(hp.value ?? 0);
  const max = Number(hp.max ?? hp.value ?? 0);
  return { value, max };
}

async function updateHp(actor, value, max) {
  const hp = getHp(actor);
  if (!hp) {
    ui.notifications.warn(i18n("Warnings.UnsupportedHp"));
    return;
  }
  const updates = {
    "system.attributes.hp.max": Math.max(1, Math.round(max)),
    "system.attributes.hp.value": Math.max(0, Math.round(value))
  };
  await actor.update(updates);
}

export function getBossData(token) {
  return token?.document?.getFlag(MODULE_ID, BOSS_FLAG) ?? null;
}

async function setBossData(token, data) {
  await token.document.setFlag(MODULE_ID, BOSS_FLAG, data);
}

function getBodyData(token) {
  return token?.document?.getFlag(MODULE_ID, BODY_FLAG) ?? null;
}

export function bodyTokensForBoss(bossToken) {
  if (!bossToken) return [];
  return allSceneTokens().filter((token) => {
    const data = getBodyData(token);
    return data?.bossTokenId === bossToken.id && data?.bossSceneId === canvas.scene.id;
  });
}

function findBossForBody(bodyToken) {
  const data = getBodyData(bodyToken);
  if (!data) return null;
  return allSceneTokens().find((token) => token.id === data.bossTokenId) ?? null;
}

export async function ensureBoss(token) {
  if (!token?.actor) return null;
  const existing = getBossData(token);
  if (existing?.baseMaxHp) return existing;

  const hp = getHp(token.actor);
  if (!hp) {
    ui.notifications.warn(i18n("Warnings.UnsupportedHp"));
    return null;
  }

  const bodyHp = Math.max(1, Number(setting("hpPerBody")) || 10);
  const initialBodies = Math.max(0, Number(setting("initialBodies")) || 20);
  const baseMaxHp = Math.max(1, hp.max - (initialBodies * bodyHp));
  const data = {
    baseMaxHp,
    attachedBodies: initialBodies,
    destroyedBodies: 0,
    createdAt: Date.now()
  };
  await setBossData(token, data);
  await recalculateBossHp(token, data, { preserveRatio: true });
  return data;
}

export async function recalculateBossHp(token, data = getBossData(token), options = {}) {
  if (!token?.actor || !data) return;
  const hp = getHp(token.actor);
  if (!hp) return;

  const bodyHp = Math.max(1, Number(setting("hpPerBody")) || 10);
  const nextMax = Math.max(1, Number(data.baseMaxHp || 1) + (Number(data.attachedBodies || 0) * bodyHp));
  let nextValue = Math.min(hp.value, nextMax);

  if (options.preserveRatio && hp.max > 0) {
    nextValue = Math.max(1, Math.round(nextMax * (hp.value / hp.max)));
  }
  if (typeof options.delta === "number") {
    nextValue = Math.max(0, Math.min(nextMax, nextValue + options.delta));
  }

  await updateHp(token.actor, nextValue, nextMax);
  await setBossData(token, data);
  refresh();
}

export async function shedBodies(token, count) {
  const data = await ensureBoss(token);
  if (!data) return;

  const available = Math.max(0, Number(data.attachedBodies || 0));
  const amount = Math.min(available, Math.max(1, Number(count) || 1));
  if (amount <= 0) {
    ui.notifications.info(i18n("Warnings.NoBodies"));
    return;
  }

  data.attachedBodies = available - amount;
  const hpPerBody = Math.max(1, Number(setting("hpPerBody")) || 10);
  await recalculateBossHp(token, data, { delta: -(amount * hpPerBody) });
  await spawnBodies(token, amount);

  ChatMessage.create({
    speaker: ChatMessage.getSpeaker({ token }),
    content: i18n("Chat.Shed", { name: token.name, count: amount })
  });
}

export async function spawnBodies(bossToken, count) {
  if (!canvas?.scene) return;
  const bodyActorName = defaultBodyActorName();
  const bodyActor = findBodyActor();
  if (!bodyActor) {
    ui.notifications.warn(i18n("Warnings.BodyActorMissing", { name: bodyActorName || "?" }));
    return;
  }

  const size = gridSize();
  const docs = [];
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i / Math.max(1, count)) + (Math.random() * 0.6);
    const distance = size * (1.3 + Math.random() * 1.4);
    const x = Math.round((bossToken.document.x + Math.cos(angle) * distance) / size) * size;
    const y = Math.round((bossToken.document.y + Math.sin(angle) * distance) / size) * size;
    const tokenData = duplicate(bodyActor.prototypeToken?.toObject?.() ?? {});
    tokenData.name = bodyActor.name;
    tokenData.actorId = bodyActor.id;
    tokenData.actorLink = false;
    applyDefaultBodyTokenVisuals(tokenData);
    tokenData.x = x;
    tokenData.y = y;
    tokenData.hidden = false;
    tokenData.flags = tokenData.flags || {};
    setProperty(tokenData, `flags.${MODULE_ID}.${BODY_FLAG}`, {
      bossTokenId: bossToken.id,
      bossSceneId: canvas.scene.id,
      bossActorUuid: bossToken.actor.uuid
    });
    docs.push(tokenData);
  }

  await canvas.scene.createEmbeddedDocuments("Token", docs);
}

async function returnBody(bodyToken, bossToken = findBossForBody(bodyToken)) {
  if (!bodyToken || !bossToken) return;
  const data = await ensureBoss(bossToken);
  if (!data) return;

  data.attachedBodies = Number(data.attachedBodies || 0) + 1;
  const hpPerBody = Math.max(1, Number(setting("hpPerBody")) || 10);
  const heal = setting("healOnReturn") ? hpPerBody : 0;
  await recalculateBossHp(bossToken, data, { delta: heal });
  await canvas.scene.deleteEmbeddedDocuments("Token", [bodyToken.id]);
}

async function advanceBody(bodyToken, bossToken = findBossForBody(bodyToken)) {
  if (!bodyToken || !bossToken) return;
  const size = gridSize();
  const returnPx = Math.max(0.5, Number(setting("returnDistance")) || 1) * size;
  if (tokenDistance(bodyToken, bossToken) <= returnPx) {
    await returnBody(bodyToken, bossToken);
    return;
  }

  const speedPx = Math.max(1, Number(setting("bodySpeed")) || 3) * size;
  const dx = bossToken.center.x - bodyToken.center.x;
  const dy = bossToken.center.y - bodyToken.center.y;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const step = Math.min(speedPx, dist);
  const nextX = bodyToken.document.x + (dx / dist) * step;
  const nextY = bodyToken.document.y + (dy / dist) * step;

  await bodyToken.document.update({
    x: Math.round(nextX / size) * size,
    y: Math.round(nextY / size) * size
  });
}

export async function advanceAllBodies(bossToken) {
  const bodies = bodyTokensForBoss(bossToken);
  for (const body of bodies) {
    await advanceBody(body, bossToken);
  }
  refresh();
}

export async function createDefaultBodyActor() {
  if (!game.user.isGM) return;
  if (game.system.id !== "dnd5e") {
    ui.notifications.warn(i18n("Warnings.Dnd5eOnly"));
    return;
  }

  const name = defaultBodyActorName();
  const existing = findBodyActor();
  if (existing) {
    if (existing.name === DEFAULT_SETTINGS.bodyActorName && existing.name !== name) {
      await existing.update({ name });
    }
    await updateDefaultBodyActor(existing);
    ui.notifications.info(i18n("Warnings.BodyActorUpdated", { name: existing.name }));
    return existing;
  }

  let actor;
  try {
    actor = await Actor.create({
      name,
      type: "npc",
      img: BODY_ACTOR_IMAGE,
      system: {
        abilities: {
          str: { value: 14 },
          dex: { value: 8 },
          con: { value: 14 },
          int: { value: 3 },
          wis: { value: 10 },
          cha: { value: 5 }
        },
        attributes: {
          ac: { flat: 12, calc: "flat" },
          hp: { value: BODY_HP, max: BODY_HP },
          movement: { walk: 20, climb: 20, units: "ft" }
        },
        details: {
          type: { value: "undead", subtype: "detached body" },
          alignment: "unaligned",
          cr: 0.5,
          biography: {
            value: `<p>${i18n("DefaultBody.Biography")}</p>`
          }
        },
        traits: {
          size: "sm",
          ci: { value: ["charmed", "frightened", "poisoned"] },
          dr: { value: ["cold", "poison"] }
        }
      },
      prototypeToken: {
        name,
        actorLink: false,
        disposition: -1,
        width: 1,
        height: 1,
        randomImg: true,
        texture: { src: BODY_TOKEN_WILDCARD, scaleX: BODY_TOKEN_TEXTURE_SCALE, scaleY: BODY_TOKEN_TEXTURE_SCALE },
        ring: {
          enabled: true,
          colors: { ring: null, background: null },
          effects: 0,
          subject: { scale: BODY_TOKEN_RING_SUBJECT_SCALE, texture: null }
        }
      }
    });
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to create default body actor`, error);
    ui.notifications.error(i18n("Warnings.BodyActorCreateFailed"));
    return;
  }

  if (!actor) {
    ui.notifications.error(i18n("Warnings.BodyActorCreateFailed"));
    return;
  }

  await updateDefaultBodyActor(actor);
  ui.notifications.info(i18n("Warnings.BodyActorCreated", { name: actor.name }));
  return actor;
}

async function loadJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Unable to load ${path}: ${response.status} ${response.statusText}`);
  return response.json();
}

function prepareActorCreateData(data) {
  const actorData = duplicate(data);
  delete actorData._id;
  delete actorData.folder;
  delete actorData.ownership;
  delete actorData._stats;
  actorData.items = (actorData.items ?? []).map(cleanItemData);
  actorData.effects = (actorData.effects ?? []).map(cleanActiveEffectData).filter(Boolean);
  return actorData;
}

function cleanItemData(item) {
  const itemData = duplicate(item);
  delete itemData._stats;
  itemData.effects = (itemData.effects ?? []).map(cleanActiveEffectData).filter(Boolean);
  return itemData;
}

function cleanActiveEffectData(effect) {
  if (!effect || typeof effect !== "object" || Array.isArray(effect) || !effect.name) return null;
  const effectData = duplicate(effect);
  delete effectData._stats;
  effectData.changes = Array.isArray(effectData.changes) ? effectData.changes : [];
  effectData.system = effectData.system && typeof effectData.system === "object" ? effectData.system : {};
  return effectData;
}

export async function createDefaultBossActor() {
  if (!game.user.isGM) return;
  if (game.system.id !== "dnd5e") {
    ui.notifications.warn(i18n("Warnings.Dnd5eOnly"));
    return;
  }

  let actorData;
  try {
    actorData = await loadJson(`modules/${MODULE_ID}/data/yarost.json`);
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to load default boss actor data`, error);
    ui.notifications.error(i18n("Warnings.BossActorCreateFailed"));
    return;
  }

  const name = String(actorData.name || "Ярость").trim() || "Ярость";
  const existing = game.actors.getName(name);
  if (existing) {
    await updateDefaultBossActor(existing, actorData);
    ui.notifications.info(i18n("Warnings.BossActorUpdated", { name }));
    return existing;
  }

  try {
    const actor = await Actor.create(prepareActorCreateData(actorData));
    ui.notifications.info(i18n("Warnings.BossActorCreated", { name: actor.name }));
    return actor;
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to create default boss actor`, error);
    ui.notifications.error(i18n("Warnings.BossActorCreateFailed"));
  }
}

async function updateDefaultBossActor(actor, actorData) {
  const data = prepareActorCreateData(actorData);
  const items = data.items ?? [];
  const effects = data.effects ?? [];
  delete data.items;
  delete data.effects;

  await actor.update({
    img: data.img,
    system: data.system,
    prototypeToken: data.prototypeToken,
    flags: data.flags ?? {}
  });

  const existingItems = actor.items.map((item) => item.id);
  if (existingItems.length) await actor.deleteEmbeddedDocuments("Item", existingItems);
  if (items.length) await actor.createEmbeddedDocuments("Item", items);

  const existingEffects = actor.effects.map((effect) => effect.id);
  if (existingEffects.length) await actor.deleteEmbeddedDocuments("ActiveEffect", existingEffects);
  if (effects.length) await actor.createEmbeddedDocuments("ActiveEffect", effects);
}

async function updateDefaultBodyActor(actor) {
  await actor.update({
    img: BODY_ACTOR_IMAGE,
    "system.abilities.str.value": 14,
    "system.abilities.dex.value": 8,
    "system.abilities.con.value": 14,
    "system.abilities.int.value": 3,
    "system.abilities.wis.value": 10,
    "system.abilities.cha.value": 5,
    "system.attributes.ac.flat": 12,
    "system.attributes.ac.calc": "flat",
    "system.attributes.hp.value": BODY_HP,
    "system.attributes.hp.max": BODY_HP,
    "system.attributes.movement.walk": 20,
    "system.attributes.movement.climb": 20,
    "system.attributes.movement.units": "ft",
    "system.details.type.value": "undead",
    "system.details.type.subtype": "detached body",
    "system.details.alignment": "unaligned",
    "system.details.cr": 0.5,
    "system.details.biography.value": `<p>${i18n("DefaultBody.Biography")}</p>`,
    "system.traits.size": "sm",
    "system.traits.ci.value": ["charmed", "frightened", "poisoned"],
    "system.traits.dr.value": ["cold", "poison"],
    "prototypeToken.name": actor.name,
    "prototypeToken.actorLink": false,
    "prototypeToken.disposition": -1,
    "prototypeToken.width": 1,
    "prototypeToken.height": 1,
    "prototypeToken.randomImg": true,
    "prototypeToken.texture.src": BODY_TOKEN_WILDCARD,
    "prototypeToken.texture.scaleX": BODY_TOKEN_TEXTURE_SCALE,
    "prototypeToken.texture.scaleY": BODY_TOKEN_TEXTURE_SCALE,
    "prototypeToken.ring.enabled": true,
    "prototypeToken.ring.subject.scale": BODY_TOKEN_RING_SUBJECT_SCALE
  });

  try {
    const featureNames = new Set(["Cling", "CrawlingReturn", "DragDown", "PileInstinct"].map((key) => i18n(`DefaultBody.${key}.Name`)));
    const oldFeatures = actor.items.filter((item) => ["feat", "weapon"].includes(item.type) && featureNames.has(item.name)).map((item) => item.id);
    if (oldFeatures.length) await actor.deleteEmbeddedDocuments("Item", oldFeatures);
    const features = [
      defaultBodyClingAttack(),
      defaultBodyFeature("CrawlingReturn", BODY_ICONS.crawlingReturn),
      defaultBodyDragDownSave(),
      defaultBodyFeature("PileInstinct", BODY_ICONS.pileInstinct)
    ];
    await actor.createEmbeddedDocuments("Item", features);
    validateDefaultBodyActor(actor);
  } catch (error) {
    console.warn(`${MODULE_ID} | Actor was created, but default feature creation failed`, error);
  }
}

function defaultBodyFeature(key, img, system = {}) {
  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      uses: {
        spent: 0,
        max: "",
        recovery: []
      },
      ...system
    }
  };
}

function activityBase(id, key, img, activationType = "action") {
  return {
    _id: id,
    type: "attack",
    name: i18n(`DefaultBody.${key}.Name`),
    img,
    sort: 0,
    activation: { type: activationType, value: 1, condition: "", override: true },
    consumption: {
      scaling: { allowed: false, max: "" },
      spellSlot: false,
      targets: []
    },
    description: { chatFlavor: "" },
    duration: { value: null, units: "inst", special: "", concentration: false, override: false },
    effects: [],
    range: { value: null, units: "ft", reach: 5, special: "", override: true },
    target: {
      template: { count: "", contiguous: false, type: "", size: "", width: "", height: "", units: "" },
      affects: { count: "1", type: "creature", choice: false, special: "" },
      prompt: true,
      override: true
    },
    uses: { spent: 0, max: "", recovery: [] },
    visibility: {
      identifier: "",
      level: { min: null, max: null },
      requireAttunement: false,
      requireIdentification: false,
      requireMagic: false
    }
  };
}

function saveActivity(id, key, img, { dc = 12, ability = "str", damage = "1d4 + 2", damageType = "bludgeoning" } = {}) {
  const activity = activityBase(id, key, img);
  activity.type = "save";
  activity.activation = { type: "action", value: 1, condition: "", override: true };
  activity.damage = {
    onSave: "none",
    parts: [damagePart(damage, damageType)]
  };
  activity.save = {
    ability: [ability],
    dc: {
      calculation: "",
      formula: String(dc)
    }
  };
  delete activity.attack;
  return activity;
}

export function damagePart(formula, type) {
  const parsed = String(formula).match(/^\s*(\d+)d(\d+)(?:\s*([+-])\s*(\d+|@\w+))?\s*$/i);
  if (!parsed) {
    return {
      number: null,
      denomination: null,
      bonus: "",
      types: [type],
      custom: { enabled: true, formula },
      scaling: { mode: "", number: null, formula: "" }
    };
  }
  return {
    number: Number(parsed[1]),
    denomination: Number(parsed[2]),
    bonus: parsed[3] ? `${parsed[3] === "-" ? "-" : ""}${parsed[4]}` : "",
    types: [type],
    custom: { enabled: false, formula: "" },
    scaling: { mode: "", number: null, formula: "" }
  };
}

function defaultBodyClingAttack() {
  const key = "Cling";
  const img = BODY_ICONS.cling;
  const id = BODY_ACTIVITY_IDS.cling;
  const activity = activityBase(id, key, img);
  activity.attack = {
    ability: "str",
    bonus: "",
    critical: { threshold: null },
    flat: false,
    type: { value: "melee", classification: "weapon" }
  };
  activity.damage = {
    critical: { bonus: "" },
    includeBase: false,
    parts: [damagePart("2d6 + 4", "bludgeoning")]
  };

  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      activities: {
        [id]: activity
      },
      activation: { type: "action", cost: 1, condition: "" },
      actionType: "mwak",
      ability: "str",
      attack: { bonus: "", flat: false },
      damage: { parts: [["2d6 + 4", "bludgeoning"]], versatile: "" },
      range: { value: 5, long: null, units: "ft" },
      target: { value: 1, width: null, units: "", type: "creature" },
      uses: { spent: 0, max: "", recovery: [] }
    }
  };
}

function defaultBodyDragDownSave() {
  const key = "DragDown";
  const img = BODY_ICONS.dragDown;
  const id = BODY_ACTIVITY_IDS.dragDown;
  return {
    name: i18n(`DefaultBody.${key}.Name`),
    type: "feat",
    img,
    system: {
      description: {
        value: i18n(`DefaultBody.${key}.Description`)
      },
      source: {
        custom: "Encounter Mechanics"
      },
      activities: {
        [id]: saveActivity(id, key, img, { dc: 12, ability: "str", damage: "2d4 + 4", damageType: "bludgeoning" })
      },
      activation: { type: "action", cost: 1, condition: "" },
      save: { ability: "str", dc: 12, scaling: "flat" },
      damage: { parts: [["2d4 + 4", "bludgeoning"]], versatile: "" },
      uses: { spent: 0, max: "", recovery: [] }
    }
  };
}

function validateDefaultBodyActor(actor) {
  const items = actor.items.filter(() => true);
  const expected = [
    BODY_ACTIVITY_IDS.cling,
    BODY_ACTIVITY_IDS.dragDown
  ];
  const missing = expected.filter((id) => !items.some((item) => item.system?.activities?.has?.(id)));
  if (missing.length) {
    console.warn(`${MODULE_ID} | Default body actor is missing activities`, {
      actor: actor.name,
      missing
    });
  }
  for (const item of items) {
    const activities = item.system?.activities;
    if (!activities?.size) continue;
    for (const activity of activities) {
      if (!/^[A-Za-z0-9]{16}$/.test(activity.id)) {
        console.warn(`${MODULE_ID} | Activity has an invalid ID`, {
          actor: actor.name,
          item: item.name,
          activity: activity.id
        });
      }
    }
  }
}

export async function returnAdjacentBodies(bossToken) {
  const size = gridSize();
  const returnPx = Math.max(0.5, Number(setting("returnDistance")) || 1) * size;
  const bodies = bodyTokensForBoss(bossToken).filter((body) => tokenDistance(body, bossToken) <= returnPx);
  for (const body of bodies) {
    await returnBody(body, bossToken);
  }
  refresh();
}

export function rollShedCount() {
  const formula = String(setting("shedFormula") || "1d4+1");
  try {
    return Math.max(1, Math.round(new Roll(formula).evaluateSync({ maximize: false }).total));
  } catch (error) {
    console.warn(`${MODULE_ID} | Bad shed formula`, error);
    return 2;
  }
}

export function registerBodyClusterSettings() {
  registerSetting("bodyActorName", {
    name: i18n("Settings.BodyActorName.Name"),
    hint: i18n("Settings.BodyActorName.Hint"),
    type: String,
    default: DEFAULT_SETTINGS.bodyActorName
  });
  registerSetting("hpPerBody", {
    name: i18n("Settings.HpPerBody.Name"),
    hint: i18n("Settings.HpPerBody.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.hpPerBody
  });
  registerSetting("initialBodies", {
    name: i18n("Settings.InitialBodies.Name"),
    hint: i18n("Settings.InitialBodies.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.initialBodies
  });
  registerSetting("shedFormula", {
    name: i18n("Settings.ShedFormula.Name"),
    hint: i18n("Settings.ShedFormula.Hint"),
    type: String,
    default: DEFAULT_SETTINGS.shedFormula
  });
  registerSetting("autoShedOnFastMove", {
    name: i18n("Settings.AutoShedOnFastMove.Name"),
    hint: i18n("Settings.AutoShedOnFastMove.Hint"),
    type: Boolean,
    default: DEFAULT_SETTINGS.autoShedOnFastMove
  });
  registerSetting("fastMoveDistance", {
    name: i18n("Settings.FastMoveDistance.Name"),
    hint: i18n("Settings.FastMoveDistance.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.fastMoveDistance
  });
  registerSetting("bodySpeed", {
    name: i18n("Settings.BodySpeed.Name"),
    hint: i18n("Settings.BodySpeed.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.bodySpeed
  });
  registerSetting("returnDistance", {
    name: i18n("Settings.ReturnDistance.Name"),
    hint: i18n("Settings.ReturnDistance.Hint"),
    type: Number,
    default: DEFAULT_SETTINGS.returnDistance
  });
  registerSetting("healOnReturn", {
    name: i18n("Settings.HealOnReturn.Name"),
    hint: i18n("Settings.HealOnReturn.Hint"),
    type: Boolean,
    default: DEFAULT_SETTINGS.healOnReturn
  });
}

export async function resetBoss(token) {
  await token.document.unsetFlag(MODULE_ID, BOSS_FLAG);
  ui.notifications.info(i18n("Warnings.ResetDone"));
}

Hooks.on("preUpdateToken", (document, changes) => {
  if (!game.user.isGM) return;
  if (!Number.isFinite(changes.x) && !Number.isFinite(changes.y)) return;
  tokenMoveStarts.set(document.id, { x: Number(document.x || 0), y: Number(document.y || 0) });
});

Hooks.on("updateToken", async (document, changes) => {
  if (game.user.isGM && canvas?.ready && setting("autoShedOnFastMove") && getBossData(document.object)) {
    const moved = Number.isFinite(changes.x) || Number.isFinite(changes.y);
    if (moved) {
      const start = tokenMoveStarts.get(document.id) ?? { x: Number(document.x || 0), y: Number(document.y || 0) };
      tokenMoveStarts.delete(document.id);
      const oldX = Number(start.x || 0);
      const oldY = Number(start.y || 0);
      const newX = Number(changes.x ?? document.x);
      const newY = Number(changes.y ?? document.y);
      const distance = Math.hypot(newX - oldX, newY - oldY);
      const threshold = Math.max(1, Number(setting("fastMoveDistance")) || 6) * gridSize();
      if (distance >= threshold) {
        await shedBodies(document.object, rollShedCount());
      }
    }
  }
  refresh();
});

Hooks.on("combatTurn", async (combat) => {
  if (!game.user.isGM || !canvas?.scene) return;
  const token = canvas.tokens.get(combat.current?.tokenId);
  if (!token || !getBodyData(token)) return;
  await advanceBody(token);
});
