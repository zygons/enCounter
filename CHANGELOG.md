# Changelog

All notable changes to enCounter will be documented here.

## Unreleased

### 0.4.0-alpha.1 — Alpha 4 (development)

#### Added

- Automatic Combat Event Sounds with per-encounter event mappings, multiple events per sound, individual volume controls, previews and a global enable switch.
- Emerald Grove theme and graphical banner/corner artwork for Original, Sci-Fi, Fantasy and Emerald Grove.
- Hide-on-add combatant controls, encounter-name visibility and refinements to visible combatant status and Player Display privacy.
- Exclusive DM Console control using browser Web Locks, with a waiting-console handoff.
- External disk backup health, last successful backup timestamp, Back Up Now control and a shutdown warning when backup fails.
- Distinct Ready, Saving, Saved and Save Failed states.

#### Changed and fixed

- Corrected Scene/Combat playback startup after resuming an encounter, fade cancellation, master-volume behavior, background-tab fades, stalled playback and rapid phase transitions.
- Preserved live mix and event-sound configuration across encounter transitions; retained saved selections while asset lists load.
- Corrected Compendium preview overlap and decorative corner artwork obscuring text.
- Improved asset filename allocation, atomic file writes and Compendium cache concurrency.
- Wait for database transaction completion before reporting success; prevent overlapping saves from hiding failures.
- Use a single read-only transaction for consistent full database exports; serialize automatic backup generation and submission.
- Validate backup structure, schema, record IDs and nested data; abort failed import transactions; preserve recovery snapshots when omitted from automatic backups.
- Validate disk backups before publishing or restoring them; preserve existing valid backups on failed writes.
- Strengthen localhost Host/Origin checks, cross-site write protection, static file restrictions and safe rendering of user-supplied values.
- Verify application version, server protocol and installation identity at startup; reject incompatible running servers without forced termination and improve Windows port detection.
- Align application version, executable metadata and browser cache identifiers with Alpha 4.
- Run JavaScript and Python regression suites on both Windows and Linux before portable packaging.
- Audit all 20 theme artwork files, version references, bundled documentation and compressed package contents; reject unexpected user assets and runtime data.
- Generate cross-platform ASCII/LF SHA-256 checksum files and verify package integrity; reject incorrect checksum formatting.
- Collect version-specific runtime license notices and a hashed runtime inventory for both portable platforms; audit their presence and integrity in the final archive.
- Standardize Windows ZIP paths to forward slashes and preserve required empty directories.
- Prevent readiness probes from competing with the server for its port; improve headless launcher diagnostics.
- Add responsive padding and borders to the Timer configuration panel across all four themes.
- Source the Windows desktop x64 Visual C++ runtime from verified local REDIST files, remove bundled Windows system CRT/API-set copies, and introduce a versioned runtime acceptance gate.
- Update SRD attribution and artwork provenance; separate local Windows release packaging from hosted source tests and Linux builds. Publication remains pending review.

#### Compatibility and verification

- IndexedDB and backup schema remain version 3; export data and copy local media separately before upgrading.
- Regression suite: 305 JavaScript tests and 133 Python tests (438 total) passed independently on the source archive for candidate commit `3bb6738`. The CI Linux artifact was independently inspected; exact latest CI test pass/skip counts are not recorded here. The Windows symbolic-link test may skip if privileges are unavailable.
- Production Windows runtime agreement integration and portable testing passed all 14 acceptance checks on the development PC and an independent Windows 11 PC, as reported by the maintainer. The CI Linux artifact passed independent checksum, archive and server startup checks; full interactive Linux desktop/audio testing remains unverified.
- Updated the Alpha 4 User Guide for the production Windows agreement, local acceptance storage, Linux community support, troubleshooting and third-party licensing; existing illustrative screenshots are retained. Both `3bb6738` candidate portable archives passed independent checksum, runtime-notice inventory and source-content audits. The maintainer confirmed original/AI-assisted demonstration artwork. Official publication and Windows public binary redistribution remain on hold; regenerate and audit packages with the updated documentation before publication.

## 0.3.0-alpha.1 - 2026-11-08

### Added

- New **Run / Prepare** workspace model with dedicated Characters, Compendium, Encounters, Assets, and Data & Tools preparation areas.
- **Quick Encounter** workflow and unified Add Combatant flow for Library, Compendium, and temporary combatants.
- D&D 5E SRD creature **Compendium** search with direct Add to Encounter and editable Save/Refresh Library workflows.
- Separate **Reusable Encounter Templates** and **Saved Encounter States** for fresh prepared encounters versus resumable live-session progress.
- Direct pre-game encounter setup editor for roster, Scene/Combat presentation, audio, Sound Cues, and prepared Timer configuration.
- **Active Turn** Quick Actions for HP, Conditions, Recovery, Exhaustion, visibility, Defeated, and Return to Combat.
- D&D 5E recovery states and integrated Death Saves for Player combatants, including Downed, Stable, Dead, Stabilize, and Return to Combat workflows.
- Runtime Timer checkpoint recovery for application restarts.
- Release audit tooling and packaged-executable smoke tests for Windows and Linux portable builds.

### Changed

- Simplified combatant rows for faster scanning; less-frequent combat actions now live in the `...` menu.
- Player Display controls now use **Open Display**, **Show Scene**, **Show Combat**, and **Send to Standby**.
- User-facing terminology standardized on **Quick Encounter** and **Sound Cues**.
- Character Library moved to a compact table-style workspace with category, system, source, and search filters.
- Library-linked combatants can refresh durable Library data while preserving live combat state.
- Compendium-linked records use provider identity rather than creature name alone for refresh/synchronization.
- Encounter preparation, Scene/Combat media, audio, Timer, and persistence behavior were consolidated around the new Template/State model.
- Responsive layout, theme consistency, Active Turn hierarchy, and high-zoom behavior were polished across the DM Console.

### Fixed

- Improved Scene/Combat audio lifecycle handling when configured tracks fail to start or no Scene audio is configured.
- Hardened startup handling so a compatible duplicate launch reuses the existing local server instead of competing for port 5500.
- Strengthened asset-reference checks across the Library, Templates, Saved States, active Run encounter, and recovery snapshots before deletion.
- Preserved recovery/death-save state through normalization, persistence, and Library synchronization where appropriate.
- Corrected high-zoom header behavior and multiple Alpha 3 workflow/terminology regressions.

### Security / Release Hardening

- Local launcher remains bound to `127.0.0.1` and rejects inappropriate Host/Origin requests.
- Added/strengthened Content Security Policy, cache control, `nosniff`, frame, Cross-Origin-Resource-Policy, and Permissions-Policy behavior.
- Moved theme bootstrap code out of inline scripts for CSP compatibility.
- Restricted direct Compendium browser fallback to the configured D&D 5E API origin.
- Pinned PyInstaller build dependencies and Windows/Linux CI baselines.
- Portable builds now run `programs/release_audit.py` before archive publication and generate SHA-256 checksums.

### Verification

- Automated regression suite: **145 tests passed, 0 failed**.
- Local Windows portable build, release audit, executable launch, and clean-shutdown verification completed.
- Native Linux build/release-audit/smoke verification is performed by the Ubuntu GitHub Actions job; manual Linux desktop testing remains deferred.

### Notes

- This is the first release in the Alpha 3 line.
- Remote Compendium creature artwork is intentionally not imported; DMs can assign their own local portraits.
- Detailed SWSE unconscious/recovery-check automation remains deferred; Alpha 3 provides manual recovery-state support.
- Export important data before upgrading between Alpha builds.

## 0.2.0-alpha.2 - 2026-10-01

### Added

- Structured D&D 5E conditions with multi-condition support and removable condition chips in the DM Console.
- Player Display badges for D&D 5E conditions and Exhaustion.
- Separate D&D 5E Exhaustion level tracking from 0 through 6.
- Saved Encounter persistence for prepared Timer configuration, including timer name, duration, skin, display mode, player visibility, and numeric-display preferences.
- Regression tests for D&D 5E condition normalization, Exhaustion limits, Timer configuration normalization, transient-state reset behavior, audio failure handling, and release-version consistency.

### Fixed

- Saved Encounters and presets now clear transient D&D 5E conditions and Exhaustion when creating or loading a fresh reusable encounter, matching existing HP/status/Condition Track reset behavior.
- Saved Encounter Timer configuration now reloads in a fresh Ready state instead of being lost between sessions. Running, paused, completed, remaining-time, and end-timestamp state are intentionally not persisted as reusable encounter configuration.
- Scene and Combat Soundscape playback no longer reports a playing state when every configured track fails to start.
- Scene Audio now reports when no Scene audio is configured instead of reporting a successful start.
- Corrected the Player Display fallback version text.
- Removed accidental Markdown code fences from `.gitignore`.
- Corrected the Windows build User Guide source path and aligned Windows/Linux release packaging.
- Build scripts now read the release version from `docs/VERSION.txt`, reducing future package-version drift.

### Notes

- This is a maintenance release in the Alpha 2 line intended to replace `0.2.0-alpha.1` as the recommended download.
- The IndexedDB schema version remains unchanged because the new Timer and 5E fields are properties within existing encounter/combatant records.
- Existing Alpha 2 browser data is normalized automatically; users should still use **Export Everything** before upgrading.

## 0.2.0-alpha.1 - 2026-09-13

### Added

- Saved Encounter Library workflow with **Save**, **Save As**, **Load**, **Duplicate**, and **Delete** while keeping the loaded encounter as a working copy so game-session changes do not automatically overwrite the reusable Saved Encounter.

- Encounter phases for **Prepared**, **Scene / Roleplay**, **Combat**, and **Complete** states.

- Player Display **Scene mode** that shows encounter artwork without initiative or combat information while still allowing visual timers.

- Separate **Scene Image** and **Combat Background** selections for prepared encounters.

- Visual Timer system for Scene and Combat encounters.

- Visual Timer controls for:
  - Start
  - Pause
  - Resume
  - Reset
  - Stop
  - Add 10 seconds
  - Subtract 10 seconds
  - Add 1 minute
  - Subtract 1 minute

- Three visual timer skins:
  - Fantasy Hourglass
  - Candle
  - Sci-Fi Pixel Depletion

- Timer display modes for different presentation needs, including overlay, featured, and focus-style presentation.

- Independent options for showing the timer and numeric countdown on the DM Console and Player Display.

- Synchronized Player Display timer state so the DM and player-facing displays remain aligned during a running countdown.

- Encounter Soundscape system with:
  - Scene music
  - Layered scene ambience
  - Combat music
  - Combat ambience
  - Master volume
  - Fade transitions
  - Scene-to-combat audio switching
  - Optional return to scene audio after combat

- Per-ambience combat transition behavior, allowing scene ambience to continue, lower in volume, or stop when combat begins.

- Audio asset folders and import support for:
  - MP3
  - OGG
  - WAV
  - FLAC

- Prepared one-shot audio cues that can be configured as part of an encounter.

- Live **Prepared Cue** buttons on the Encounter tab, populated automatically from the loaded encounter's Soundscape and usable during both Scene and Combat phases.

- Player Display initiative auto-centering. The active visible combatant is automatically brought into view and centered as initiative advances.

- DM initiative tracking and Auto-Follow.

- The DM Console now follows the current initiative order and clearly identifies the combatant whose turn is currently active.

- The DM Console automatically brings the active combatant into view when:
  - Combat starts.
  - **Next Turn** is selected.
  - **Previous Turn** is selected.
  - **Set Turn** is used.
  - A delayed or readied combatant resumes and takes the current turn.

- Current-turn highlighting on the DM Console remains synchronized with the Player Display so both screens reflect the same active combatant.

### Changed

- Player Display presentation is now modeled as **Stand By**, **Scene**, or **Combat** instead of only visible or hidden.

- **Start Combat** can automatically transition scene audio to combat audio when configured.

- **End Combat** can automatically restore the previous scene Soundscape when configured.

- Encounter data normalization now preserves Soundscape, display, phase, scene/combat image, and Saved Encounter metadata.

- Soundscape configuration is now encounter-bound rather than maintained as a separate Soundscape Library.

- Loading a Saved Encounter restores its Soundscape configuration and Prepared Cue assignments.

- Loading a Saved Encounter does **not** automatically begin audio playback. Scene or Combat audio remains under DM control.

- Soundscape editor wording now makes clear that Soundscapes are stored with and loaded automatically from Saved Encounters.

- Encounter remains the primary live game-control screen and now includes Saved Encounter controls, Scene/Combat phase controls, scene/combat images, audio controls, and Prepared Cue buttons.

- Timer and Soundscape configuration are available as dedicated DM Console navigation sections.

- Improved synchronization between Scene, Combat, timer, Soundscape, initiative, and Player Display state.

- Initiative order on both the DM Console and Player Display now tracks the same current combatant as turns advance.

- Player Display initiative cards automatically reposition so the current combatant remains visible and centered rather than moving off-screen during longer initiative orders.

- DM initiative tracking now moves through the encounter order alongside the Player Display, making it easier for the DM to see:
  - Who is currently acting.
  - Where the current combatant is within the initiative order.
  - Which combatant will act as initiative continues.

- DM Auto-Follow occurs only when the active turn changes. Ordinary combatant edits do not force the DM screen back to the active combatant.

- HP changes, damage/healing, status edits, Condition Track changes, resource changes, Hide/Reveal actions, and other non-turn edits leave the DM's current scroll position unchanged.

- Improved initiative usability for larger encounters where the full combatant list cannot fit on the screen at once.

### Notes

- This is an **Alpha / pre-release** version of enCounter.

- The Timer, Soundscape, Saved Encounter, Scene/Combat presentation, and initiative-follow systems remain Alpha features and may continue to evolve.

- Player Display initiative centering and DM Auto-Follow use the same active encounter turn state, keeping DM and player-facing initiative presentation aligned.

- DM Auto-Follow is intentionally triggered by turn changes rather than every encounter render so the DM can edit another combatant without the screen unexpectedly jumping away.

- Audio configuration and media references are saved with Saved Encounters, but active playback state is not treated as permanent encounter state.

- Imported audio files remain local assets and are not embedded directly into JSON backup/export files.

- Export important Library and encounter data before upgrading between Alpha versions.

## 0.1.0-alpha.2 - 2026-09-05

### Maintenance

- Published the second enCounter Alpha release and updated release-facing documentation for `0.1.0-alpha.2`.

- Standardized documentation for the single-button Player Display workflow:
  - **Start Player Display**
  - **Hide Player Display**
  - **Show Player Display**

- Clarified the **STAND BY** privacy-screen workflow for making private DM changes without exposing them to players.

- Clarified that the Player Display and DM Console must use the same browser profile for local synchronization.

- Expanded Player Display synchronization and troubleshooting documentation, including DM Sync connected/disconnected behavior.

- Updated Alpha documentation while retaining the existing initiative, hidden-combatant, backup, Library, and portable-build functionality established during the initial Alpha hardening cycle.

### Notes

- This release remained part of the original `0.1.0` Alpha development line.

- The subsequent Saved Encounter, Scene/Combat presentation, Timer, Soundscape, and enhanced initiative-follow work was developed after this Alpha milestone and is included in `0.2.0-alpha.1`.

## 0.1.0-alpha.1 - 2026-08-20

### Added

- Initial enCounter Alpha release baseline.

- DM encounter console and separate Player Display.

- Reusable Library for players, NPCs, enemies, and creatures.

- Generic, SWSE, 5E, and custom system profiles.

- Local asset handling, backup/export/import, and recovery features.

- Clean Windows portable build workflow using PyInstaller.

- Clean Linux x86_64 portable build workflow using PyInstaller.

- AI Assistance Disclosure for development transparency.

### Distribution

- Standardized Alpha version identifiers.

- Isolated Alpha IndexedDB name (`enCounterAlphaDB`).

- Build scripts exclude prior user data and personal campaign assets.

- Licensed the project under the MIT License.

- Added Windows/Linux release SHA-256 checksum generation.

- Hardened GitHub Actions permissions and cross-platform Python invocation.

### Pre-publication hardening

- Restricted the local HTTP server to required public application resources instead of serving the entire project root.

- Added local Host/Origin checks, response security headers, and image signature validation for uploads.

- Added graceful application shutdown from the DM Console.

- Added BroadcastChannel fallback synchronization for browsers where BroadcastChannel is unavailable.

- Added stricter backup/import validation and atomic full-database imports.

- Fixed single Library-entry imports and made **Export Everything** include recovery snapshots.

- Fixed Settings module changes so the encounter UI rerenders immediately.

- Normalized imported settings, encounters, combatants, and local asset references before use.

- Removed duplicate encounter broadcasts from UI-only renders; encounter changes now broadcast from save operations.

- Added Player Display DM Sync connected/disconnected status and DM-presence heartbeats.

- Added a documented single-DM-window workflow warning for the current Alpha.

- Applied the same local Origin policy to GET/HEAD requests as POST requests when an Origin header is present.

- Added dependency-free Node unit tests for normalization, initiative sorting, asset sanitization, and turn-transition behavior.

- Changed hidden combatants so they remain fully visible to the DM but are completely omitted from the Player Display until **Reveal to Players** is clicked.

- Added Player Display visibility tests for hidden combatants and next-turn selection.
