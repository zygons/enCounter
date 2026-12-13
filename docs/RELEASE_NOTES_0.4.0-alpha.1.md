# enCounter 0.4.0-alpha.1 — Alpha 4 Release Notes

**Status:** Draft — development checkpoint, not yet published
**Release date:** TBD
**License:** MIT
**Target platforms:** Windows portable and Linux portable (architecture-specific)
**Scope:** Changes since `0.3.0-alpha.1`

## Soundscape, Visual Experience & Reliability Update

Alpha 4 builds on the Run / Prepare workspace introduced in Alpha 3. It adds automatic combat sound effects, graphical themes and more flexible player visibility, while improving data integrity, local server security and session reliability.

## New features

- **Combat Event Sounds:** Assign local one-shot audio to live events such as Damage, Healing, Downed, Defeated, Turn Starts, visibility changes and D&D 5E death saves. Cards support multiple events, individual volume and previews. A global setting enables automatic playback without deleting configured assignments when disabled.
- **Visual themes:** Emerald Grove joins Original, Sci-Fi and Fantasy. Graphical banners and decorative panel artwork improve the DM Console presentation.
- **Visibility controls:** Hide combatants as they are added where the control is offered, and choose whether to display the encounter name to players.
- **Exclusive DM Console:** A second DM Console on the same browser profile and origin waits for control rather than editing stale encounter data. Close the active tab after saves finish to hand control over; Player Displays remain independent.
- **Backup health:** Data & Tools shows disk-backup health and last successful write time, with Back Up Now and a shutdown warning for failed enabled backups.

## Reliability and usability

- Corrected audio startup after resuming an active encounter, Scene/Combat transitions, master volume, mute, overlapping fades and playback cancellation. A slow audio track no longer delays an encounter save or phase update.
- Preserved live mix, configured audio selections and event assignments during normal encounter workflows.
- Improved Player Display privacy, Compendium layout and decorative corner readability.
- Wait for IndexedDB transactions to commit before confirming saves. Show failures visibly and protect against overlapping save notifications.
- Use a consistent read-only database transaction for full exports; serialize automatic backup work and write external backups atomically.
- Validate backup structure, versions, identifiers and nested records before import; abort failed write transactions. Preserve recovery snapshots when an automatic backup omits them.
- Prevent concurrent asset uploads from accidentally overwriting each other; protect Compendium cache writes with unique temporary files and atomic publication.
- Strengthen localhost request validation, directory/static file restrictions and literal-text rendering of user content.
- Improve launcher compatibility checks using application version, server protocol and installation identity; refuse incompatible instances without forcing them to terminate. Improve Windows port detection.

## Upgrading from Alpha 3

1. In your existing build, finish saves and use **Prepare → Data & Tools → Export Everything**. Keep the JSON outside the installation folder.
2. Separately copy custom portraits, backgrounds, icons, tokens and audio assets. JSON stores file references, not media bytes.
3. Exit enCounter normally and close the old DM Console tab.
4. When Alpha 4 is published, extract the complete portable package to a new writable directory. Use the matching operating system/architecture and verify the published checksum when practical.
5. Start Alpha 4 using your usual browser profile and localhost origin. Check the Library, encounters, custom media, Player Display and audio. Restore data only if needed and copy media to matching relative asset paths.

IndexedDB and backup schema remain version 3. Do not clear browser site data as part of a routine upgrade. Compatibility with all historical Alpha 1 and Alpha 2 exports has not been established.

## Verification and known limitations

- Development test baseline: 304 JavaScript tests and 58 Python tests; final CI results, Windows and Linux portable results and release date will be recorded after verification.
- Windows symbolic-link testing may skip if the required privilege is unavailable.
- Exclusive DM Console protection applies within the same browser profile and origin, not across different browsers/profiles/addresses. A current browser with Web Locks support is required.
- The server remains local-only at `127.0.0.1`; the Player Display is intended for a second screen on the same machine, not remote network clients.
- JSON exports do not include media files. Keep separate media backups. The D&D 5E Compendium does not import remote creature artwork; uncached requests require internet access.
- Alpha software: back up important data before upgrading and report reproducible defects with version, platform and browser information.

See the bundled User Guide, `README.md`, and `CHANGELOG.md` for additional information. This draft must be finalized before tagging and publishing the release.
