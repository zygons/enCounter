# enCounter — Alpha 4 Encounter Presentation, Audio, Timer, and Initiative Workflow

This document describes the encounter presentation and live-session workflow for **enCounter v0.4.0-alpha.1**.

Alpha 4 separates **Run** from **Prepare**. Reusable encounter setup is managed under **Prepare → Encounters**, while live game operation happens under **Run → Active Encounter**.

## Prepare an encounter

1. Open **Prepare → Encounters**.
2. Create a new encounter build or select a **Reusable Encounter Template**.
3. Add Library combatants to the template.
4. Configure the Scene background, Combat background, Scene audio, Combat audio, fade/transition behavior, Sound Cues, and Combat Event Sounds.
5. Configure the prepared Timer if the encounter uses one.
6. Click **Save Encounter Setup**.
7. When needed, use **Save Current Run as Template** to intentionally turn a useful live Run encounter into a reusable template.

Reusable templates reset transient live-combat progress when loaded. Use a **Saved Encounter State** when you need to resume live session progress instead.

## Start or resume play

From **Run → Active Encounter**:

- Use **+ Quick Encounter** for a session-only encounter.
- Use **Load / Resume → Reusable Template → Load Template** for a fresh prepared encounter.
- Use **Load / Resume → Saved Encounter State → Resume State** to continue a live saved session.

## Player Display modes

The Run workspace provides **Display Controls**:

- **Open Display** — opens the player-facing window.
- **Show Scene** — shows roleplay/exploration presentation.
- **Show Combat** — shows combat/initiative presentation.
- **Send to Standby** — returns players to the privacy screen without ending the DM's current encounter phase.

Hidden combatants remain omitted from the Player Display until revealed. Select **Hide combatant when adding** where available to introduce reinforcements privately. Use **Show encounter name to players** to control the encounter title. Keep the Player Display and DM Console on the same browser profile and origin.

## Initiative and Active Turn

During combat, the Active Turn panel provides the current combatant's portrait, HP, defense/stat, initiative, statuses, and Quick Actions.

Use **Previous** / **Next Turn** to move through eligible initiative combatants. DM Auto-Follow brings the active combatant into view only when the active turn changes, so ordinary edits do not pull the DM away from another row.

The Player Display centers the current visible combatant when the turn changes.

## D&D 5E recovery

For D&D 5E Player combatants, reaching 0 HP automatically enters **Downed** recovery and adds **Unconscious**. The Recovery panel provides Death Saves, Stabilize, Mark Dead, Defeated, and Return to Combat controls.

Death Save automation in Alpha 4:

- Natural 20: regain 1 HP and return to Normal.
- Natural 1: two failures.
- 10–19: one success.
- 2–9: one failure.
- Three successes: Stable.
- Three failures: Dead.

Damage at 0 HP records one failure; add an extra failure manually when the hit should count for more than one.

## Soundscape, Sound Cues and Combat Event Sounds

Scene and Combat audio remain encounter-bound.

Prepared configuration can include:

- Scene music
- Scene ambience layers
- Combat music
- Combat ambience
- master volume
- fade/transition behavior
- automatic Scene-to-Combat switching
- optional return to Scene audio
- up to three manual one-shot Sound Cues
- automatic Combat Event Sound assignments

Sound Cues appear in the Run workspace after the encounter setup is saved/applied. Audio plays from the DM computer; the Player Display is visual-only.

### Configure automatic Combat Event Sounds

1. Import a local audio file through **Prepare → Assets** (Sound Effects is the recommended category).
2. In **Prepare → Encounters**, select a reusable template and expand **Combat event sounds** in its setup editor. For the active encounter, use the **Audio** tool instead.
3. Click **+ Add Event Sound**, select the audio asset, adjust its volume, and choose one or more events on the card. Use Preview to check the effect.
4. Save Encounter Setup for the template, or **Apply Live Mix** for the active encounter. Update the reusable template intentionally if you want live changes saved there.
5. In **Settings → Combat Event Sounds**, select **Enable automatic combat event sounds**.

Available events:

| Group | Events |
| --- | --- |
| HP & Recovery | Damage, Healing, Downed, Stabilized, Returned to Combat, Marked Dead |
| Combat | Defeated, Turn Starts, Revealed to Players, Hidden from Players |
| D&D 5E | Death Save Success, Death Save Failure |

Automatic sounds respond to live DM actions, not loading, restoring or synchronizing encounters. Disabling automatic sounds retains the assignments and leaves Preview available. Master volume applies to background music, ambience and one-shot effects; 0% silences playback. Manual Sound Cues are distinct from automatic event sounds. Consider whether a sound triggered by a hidden creature could reveal its presence to players.

### Scene and Combat playback

Use Scene mode or Scene Audio to play the configured scene soundscape. Start Combat switches audio when automatic switching is enabled. Ending Combat returns to scene audio when that option is configured. Audio starts independently of encounter saves; a failed track should not stall initiative or Player Display changes. When resuming after restart, use the existing active encounter instead of reloading its template, which resets live progress. If audio is missing, check the saved assignments, media files, master volume and browser playback permissions.

## Timer behavior

Reusable encounter templates preserve prepared Timer configuration, including name, duration, skin, display mode, visibility, and numeric-countdown preferences.

Loading a template starts with a fresh Ready timer rather than restoring an old running countdown. Alpha 4 also maintains a separate runtime timer checkpoint so a live timer can be recovered after an application restart when appropriate.

## End of session

1. Wait for **SAVED**. If **SAVE FAILED** appears, investigate before relying on the latest changes.
2. Save an encounter state if you need to resume the live session later.
3. In **Prepare → Data & Tools**, review external backup health and use **Back Up Now** as needed. Use **Export Everything** for a milestone JSON backup; keep separate copies of custom media files.
4. Click **Exit enCounter**. If the final external backup fails, consider canceling shutdown and exporting a JSON backup first.
5. Wait for the local server to stop, then close the browser tab.

To transfer control to another DM Console while keeping the server running, request control in the waiting console, finish saves in the active one, then close its tab instead of using Exit enCounter.
