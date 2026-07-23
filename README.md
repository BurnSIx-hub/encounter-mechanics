# Encounter Mechanics

GM tools for unique Foundry VTT encounter and boss mechanics.

## Body Cluster

First included mechanic: a boss made of bodies.

- Bind a selected token as the boss.
- Each attached body increases the boss maximum HP.
- Fast movement or the Dash button sheds bodies.
- Detached body tokens crawl back toward the boss.
- If a body reaches the boss, it merges back and can heal the boss.

## Quick Start

1. Enable the module in Foundry.
2. Open the token controls and click **Encounter Mechanics**.
3. Create or configure the detached body actor.
4. Select the boss token.
5. Click **Bind Selected as Boss**.
6. Use **Dash: Shed Bodies** or move the bound boss quickly across the scene.

## Notes

- Automatic HP changes currently use `system.attributes.hp`, which fits D&D5e-style actors.
- The default detached body actor helper is available only in the D&D5e system.
- RU and EN localizations are included.
