/** «Ракетный залп» Шина: выдача умения в мире «Парадигма» и анимация. Перенесено из main.mjs. */

import { MODULE_ID, damagePart, gridSize } from "./body-cluster.mjs";

const ROCKET_BARRAGE_ACTIVITY_ID = "rocketBarrage001";
const ROCKET_BARRAGE_IDENTIFIER = "rocket-barrage";
const ROCKET_BARRAGE_NAME = "Ракетный залп";
const ROCKET_BARRAGE_ICON = "modules/fifthpendium/assets/icons/abilities/gunslinger/cannonball-salvo-purple.webp";
const ROCKET_BARRAGE_ACTOR_NAMES = ["Шин Генезис", "Шин", "Shin Genesis", "Shin"];
const ROCKET_BARRAGE_WORLD_ID = "para";
const ROCKET_BARRAGE_INSTALL_VERSION = 3;
const ROCKET_BARRAGE_MISSILE_FX = "modules/jb2a_patreon/Library/Generic/Weapon_Attacks/Ranged/LaunchGrenade03_01_Regular_Orange_60ft_2800x400.webm";
const ROCKET_BARRAGE_IMPACT_FX = "modules/jb2a_patreon/Library/Generic/Explosion/ShrapnelBomb01_01_Regular_Red_800x800.webm";

let rocketBarrageInstalling = false;
const rocketBarrageAnimatedWorkflows = new Set();

Hooks.on("renderActorSheet", (sheet) => {
  const actor = sheet?.actor ?? sheet?.document;
  if (isRocketBarrageTargetActor(actor)) installRocketBarrage(actor);
});

Hooks.on("renderActorSheetV2", (sheet) => {
  const actor = sheet?.actor ?? sheet?.document;
  if (isRocketBarrageTargetActor(actor)) installRocketBarrage(actor);
});

Hooks.on("midi-qol.preItemRollV2", ({ workflow } = {}) => {
  playRocketBarrageAnimation(workflow);
});

Hooks.on("midi-qol.RollComplete", (workflow) => {
  playRocketBarrageAnimation(workflow);
});

export async function installRocketBarrage(preferredActor = null) {
  if (!game.user?.isGM) return null;
  if (game.world?.id !== ROCKET_BARRAGE_WORLD_ID) return null;
  if (rocketBarrageInstalling) return null;

  const actor = findRocketBarrageActor(preferredActor);
  if (!actor) {
    console.warn(`${MODULE_ID} | ${ROCKET_BARRAGE_NAME}: target actor was not found.`, {
      expectedNames: ROCKET_BARRAGE_ACTOR_NAMES,
      loadedActors: game.actors?.map?.((actor) => actor.name)
    });
    return null;
  }

  rocketBarrageInstalling = true;
  try {
    const itemData = rocketBarrageItemData();
    const existing = actor.items.find((item) => item.system?.identifier === ROCKET_BARRAGE_IDENTIFIER || item.name === ROCKET_BARRAGE_NAME);

    if (existing) {
      if (existing.getFlag(MODULE_ID, "rocketBarrageVersion") === ROCKET_BARRAGE_INSTALL_VERSION) return existing;
      await existing.update(itemData);
      console.info(`${MODULE_ID} | Updated ${ROCKET_BARRAGE_NAME} for ${actor.name}`);
      return existing;
    }

    const [created] = await actor.createEmbeddedDocuments("Item", [itemData]);
    ui.notifications.info(`Добавлен навык "${ROCKET_BARRAGE_NAME}" для ${actor.name}.`);
    console.info(`${MODULE_ID} | Created ${ROCKET_BARRAGE_NAME} for ${actor.name}`);
    actor.sheet?.render?.(false);
    return created;
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to install ${ROCKET_BARRAGE_NAME}`, error);
    ui.notifications.error(`Не удалось добавить "${ROCKET_BARRAGE_NAME}". Подробности в консоли.`);
    return null;
  } finally {
    rocketBarrageInstalling = false;
  }
}

function findRocketBarrageActor(preferredActor = null) {
  if (isRocketBarrageTargetActor(preferredActor)) return preferredActor;

  for (const name of ROCKET_BARRAGE_ACTOR_NAMES) {
    const actor = game.actors?.getName?.(name);
    if (actor) return actor;
  }

  const targets = ROCKET_BARRAGE_ACTOR_NAMES.map(normalizeRocketBarrageName);
  return game.actors?.find?.((actor) => {
    const normalized = normalizeRocketBarrageName(actor.name);
    return targets.some((target) => normalized === target || normalized.includes(target));
  }) ?? null;
}

function isRocketBarrageTargetActor(actor) {
  if (!actor) return false;
  const normalized = normalizeRocketBarrageName(actor.name);
  return ROCKET_BARRAGE_ACTOR_NAMES
    .map(normalizeRocketBarrageName)
    .some((target) => normalized === target || normalized.includes(target));
}

function normalizeRocketBarrageName(name) {
  return String(name || "").toLocaleLowerCase("ru-RU").replace(/\s+/g, " ").trim();
}

function rocketBarrageItemData() {
  return {
    name: ROCKET_BARRAGE_NAME,
    type: "feat",
    img: ROCKET_BARRAGE_ICON,
    system: {
      description: {
        value: [
          "<p><strong>Ракетный залп.</strong> Шин выбирает точку в пределах 120 футов. ",
          "Каждое существо в сфере радиусом 20 футов должно совершить спасбросок Ловкости Сл 16.</p>",
          "<p><strong>Провал:</strong> цель получает 6d6 огненного урона и 3d6 дробящего урона от осколков. ",
          "<strong>Успех:</strong> половину этого урона.</p>",
          "<p><em>Анимация:</em> несколько снарядов JB2A Launch Grenade с финальным взрывом Shrapnel Bomb.</p>"
        ].join(""),
        chat: "<p>Шин выпускает ракетный залп.</p>"
      },
      source: { custom: "Encounter Mechanics" },
      identifier: ROCKET_BARRAGE_IDENTIFIER,
      type: { value: "feat", subtype: "" },
      activities: {
        [ROCKET_BARRAGE_ACTIVITY_ID]: rocketBarrageActivity()
      },
      activation: { type: "action", cost: 1, condition: "" },
      target: { value: 20, width: null, units: "ft", type: "sphere" },
      range: { value: 120, long: null, units: "ft" },
      save: { ability: "dex", dc: 16, scaling: "flat" },
      damage: {
        parts: [
          ["6d6", "fire"],
          ["3d6", "bludgeoning"]
        ],
        versatile: ""
      },
      uses: { spent: 0, max: "", recovery: [] },
      properties: [],
      requirements: "",
      advancement: {},
      cover: null,
      crewed: false,
      enchant: {},
      prerequisites: { level: null, repeatable: false, items: [] }
    },
    effects: [],
    flags: {
      [MODULE_ID]: {
        installedBy: "main.mjs",
        identifier: ROCKET_BARRAGE_IDENTIFIER,
        rocketBarrageVersion: ROCKET_BARRAGE_INSTALL_VERSION
      },
      "midi-qol": {
        rollAttackPerTarget: "default",
        removeAttackDamageButtons: "default",
        itemCondition: "",
        reactionCondition: "",
        otherCondition: "",
        effectCondition: ""
      },
      midiProperties: {
        autoFailFriendly: false,
        autoSaveFriendly: false,
        magicdam: false,
        magiceffect: false,
        noConcentrationCheck: false,
        toggleEffect: false,
        ignoreTotalCover: false
      },
      autoanimations: rocketBarrageAutoAnimationsFlags()
    }
  };
}

function rocketBarrageActivity() {
  return {
    _id: ROCKET_BARRAGE_ACTIVITY_ID,
    type: "save",
    name: ROCKET_BARRAGE_NAME,
    img: ROCKET_BARRAGE_ICON,
    sort: 0,
    activation: { type: "action", value: 1, condition: "", override: true },
    consumption: {
      scaling: { allowed: false, max: "" },
      spellSlot: false,
      targets: []
    },
    description: {
      chatFlavor: "Ракеты накрывают выбранную область."
    },
    duration: { value: null, units: "inst", special: "", concentration: false, override: false },
    effects: [],
    range: { value: 120, units: "ft", reach: null, special: "", override: true },
    target: {
      template: { count: "", contiguous: false, type: "sphere", size: "20", width: "", height: "", units: "ft" },
      affects: { count: "", type: "creature", choice: false, special: "" },
      prompt: true,
      override: true
    },
    uses: { spent: 0, max: "", recovery: [] },
    damage: {
      onSave: "half",
      parts: [
        damagePart("6d6", "fire"),
        damagePart("3d6", "bludgeoning")
      ]
    },
    save: {
      ability: ["dex"],
      dc: { calculation: "", formula: "16" }
    },
    visibility: {
      identifier: "",
      level: { min: null, max: null },
      requireAttunement: false,
      requireIdentification: false,
      requireMagic: false
    },
    midiProperties: { ignoreTraits: [] }
  };
}

function rocketBarrageAutoAnimationsFlags() {
  return {
    id: "rocket-barrage-aa",
    label: ROCKET_BARRAGE_NAME,
    menu: "range",
    isEnabled: true,
    isCustomized: true,
    fromAmmo: false,
    version: 5,
    macro: { enable: false, playWhen: "0" },
    primary: {
      video: {
        dbSection: "range",
        menuType: "weapon",
        animation: "grenadelaunch",
        variant: "03",
        color: "orange",
        enableCustom: true,
        customPath: ROCKET_BARRAGE_MISSILE_FX
      },
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 },
      options: {
        contrast: 0,
        delay: 0,
        elevation: 1000,
        isWait: false,
        opacity: 1,
        playbackRate: 1.15,
        repeat: 5,
        repeatDelay: 140,
        saturate: 0,
        size: 1,
        tint: false,
        tintColor: "#FFFFFF",
        zIndex: 1
      }
    },
    secondary: {
      enable: true,
      video: {
        dbSection: "static",
        menuType: "spell",
        animation: "explosion",
        variant: "05",
        color: "orange",
        enableCustom: true,
        customPath: ROCKET_BARRAGE_IMPACT_FX
      },
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 },
      options: {
        addTokenWidth: false,
        anchor: "0.5",
        contrast: 0,
        delay: 650,
        elevation: 1000,
        fadeIn: 100,
        fadeOut: 500,
        isMasked: false,
        isRadius: true,
        isWait: false,
        opacity: 1,
        repeat: 1,
        repeatDelay: 250,
        saturate: 0,
        size: 2.25,
        tint: false,
        tintColor: "#FFFFFF",
        zIndex: 2
      }
    },
    source: { enable: false },
    target: { enable: false },
    soundOnly: {
      sound: { enable: false, delay: 0, repeat: 1, repeatDelay: 250, startTime: 0, volume: 0.75 }
    },
    levels3d: {
      type: "explosion",
      data: {
        color01: "#ff8a00",
        color02: "#3a1a00",
        spritePath: "modules/levels-3d-preview/assets/particles/emberssmall.png"
      },
      sound: { enable: false },
      secondary: { enable: false }
    }
  };
}

async function playRocketBarrageAnimation(workflow) {
  if (!workflow || !game.user?.isGM) return;
  if (workflow.item?.system?.identifier !== ROCKET_BARRAGE_IDENTIFIER && workflow.item?.name !== ROCKET_BARRAGE_NAME) return;
  if (!game.modules.get("sequencer")?.active || typeof Sequence !== "function") {
    console.warn(`${MODULE_ID} | Sequencer is not active, ${ROCKET_BARRAGE_NAME} animation skipped.`);
    return;
  }

  const workflowId = workflow.id ?? workflow.uuid ?? `${workflow.item?.uuid}-${workflow.actor?.uuid}-${Date.now()}`;
  if (rocketBarrageAnimatedWorkflows.has(workflowId)) return;

  const source = workflow.token ?? canvas?.tokens?.controlled?.[0] ?? workflow.actor?.getActiveTokens?.()[0];
  const target = rocketBarrageTargetLocation(workflow);
  if (!source || !target) return;

  rocketBarrageAnimatedWorkflows.add(workflowId);
  setTimeout(() => rocketBarrageAnimatedWorkflows.delete(workflowId), 10000);

  try {
    const sequence = new Sequence();
    for (let i = 0; i < 5; i += 1) {
      sequence
        .effect()
        .file(ROCKET_BARRAGE_MISSILE_FX)
        .atLocation(source)
        .stretchTo(rocketBarrageOffsetTarget(target, i))
        .delay(i * 130)
        .playbackRate(1.15)
        .zIndex(2);
    }

    sequence
      .effect()
      .file(ROCKET_BARRAGE_IMPACT_FX)
      .atLocation(target)
      .delay(780)
      .scale(2.25)
      .zIndex(3);

    await sequence.play();
  } catch (error) {
    console.error(`${MODULE_ID} | Failed to play ${ROCKET_BARRAGE_NAME} animation`, error);
  }
}

function rocketBarrageTargetLocation(workflow) {
  const template = workflow.template?.object ?? workflow.template ?? null;
  const templateDocument = template?.document ?? template;
  if (Number.isFinite(templateDocument?.x) && Number.isFinite(templateDocument?.y)) {
    return { x: templateDocument.x, y: templateDocument.y };
  }

  const target = workflow.targets?.first?.() ?? workflow.hitTargets?.first?.() ?? workflow.failedSaves?.first?.();
  if (target) return target;

  return null;
}

function rocketBarrageOffsetTarget(target, index) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return target;
  const size = gridSize();
  const offsets = [
    { x: 0, y: 0 },
    { x: -0.35, y: 0.2 },
    { x: 0.4, y: -0.25 },
    { x: -0.15, y: -0.4 },
    { x: 0.3, y: 0.35 }
  ];
  const offset = offsets[index % offsets.length];
  return {
    x: target.x + (offset.x * size),
    y: target.y + (offset.y * size)
  };
}
