# enCounter 0.4.0-alpha.1 — Alpha 4 Release Notes

**Status:** Release candidate — documentation updated; final package and licensing review pending; not yet published
**Release date:** TBD
**License:** MIT for enCounter source; bundled runtime components have separate terms
**Target platforms:** Windows x64 portable; Linux x86-64 portable (experimental, community-supported)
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
- Improved Player Display privacy, Compendium layout, decorative corner readability and responsive Timer configuration panel spacing.
- Wait for IndexedDB transactions to commit before confirming saves. Show failures visibly and protect against overlapping save notifications.
- Use a consistent read-only database transaction for full exports; serialize automatic backup work and write external backups atomically.
- Validate backup structure, versions, identifiers and nested records before import; abort failed write transactions. Preserve recovery snapshots when an automatic backup omits them.
- Prevent concurrent asset uploads from accidentally overwriting each other; protect Compendium cache writes with unique temporary files and atomic publication.
- Strengthen localhost request validation, directory/static file restrictions and literal-text rendering of user content.
- Improve launcher compatibility checks using application version, server protocol and installation identity; refuse incompatible instances without forcing them to terminate. Improve Windows port detection and avoid binding the server port during readiness checks.

## Portable build and distribution improvements

- Run the complete JavaScript and Python regression suites on Windows and Linux before building release packages.
- Verify all 20 theme artwork files and their integrity, matching release versions, bundled User Guide, archive contents and exclusion of user assets and runtime backups.
- Generate and verify portable SHA-256 checksum files using ASCII and LF line endings, compatible with Git Bash and Linux.
- Include runtime license notices and a hashed component inventory in `licenses/`, with archive checks for their integrity.
- Use standard forward-slash Windows ZIP paths and preserve required empty folders.
- Verify the desktop x64 REDIST runtime and its signature and hash; use Windows-provided UCRT/API-set components. Add a versioned first-launch runtime acceptance gate for the standalone Windows package.
- Build official Windows packages locally; hosted CI runs cross-platform source tests and builds Linux packages only. Releases are published manually after review.

## Upgrading from Alpha 3

1. In your existing build, finish saves and use **Prepare → Data & Tools → Export Everything**. Keep the JSON outside the installation folder.
2. Separately copy custom portraits, backgrounds, icons, tokens and audio assets. JSON stores file references, not media bytes.
3. Exit enCounter normally and close the old DM Console tab.
4. When Alpha 4 is published, extract the complete portable package to a new writable directory. Use the matching operating system/architecture and verify the published checksum when practical.
5. Start Alpha 4 using your usual browser profile and localhost origin. Check the Library, encounters, custom media, Player Display and audio. Restore data only if needed and copy media to matching relative asset paths.

IndexedDB and backup schema remain version 3. Do not clear browser site data as part of a routine upgrade. Compatibility with all historical Alpha 1 and Alpha 2 exports has not been established.

## Verification and known limitations

- Automated test suite: 305 JavaScript tests and 133 Python tests (438 total), all passed independently against the source archive for candidate commit `3bb6738` in Linux. Latest CI job logs and individual pass/skip counts were not independently inspected.
- Production Windows portable build, SHA-256 verification and all 14 interactive acceptance checks passed on the development PC and independent Windows 11 PC, as reported by the maintainer. The CI Linux x86-64 artifact passed independent archive, checksum and executable server startup checks. Full interactive Linux desktop, audio and display synchronization testing has not been performed; community testing is encouraged.
- Seven historical schema-3 backups from an August 2026 development build (`3.0.0`) passed the JavaScript import/normalization harness and Python disk-backup validator. This does not establish compatibility with every historical Alpha release or replace a live IndexedDB restore check.
- The updated User Guide retains the illustrative Alpha 4 screenshots and adds production Windows agreement, Linux support, privacy and troubleshooting instructions. Both prior candidate packaged copies matched the source PDF; regenerate and verify both copies of the revised guide. The maintainer confirmed that the demonstration artwork was original or ChatGPT-generated; third-party rights still must be respected.
- Both candidate portable archives passed independent checksum, runtime-inventory and source-content checks. Inclusion of license notices is not a legal redistribution grant; the final Windows runtime terms, distribution channels and release authorization remain release gates.
- The maintainer reported that the private and production Windows candidates ran successfully on an independent Windows 11 PC without separately installed development/runtime tools. After the documentation update, regenerate and verify the final packages; repeat production acceptance and startup checks. Public Windows binary distribution remains on hold.
- Windows symbolic-link testing may skip if the required privilege is unavailable.
- Exclusive DM Console protection applies within the same browser profile and origin, not across different browsers/profiles/addresses. A current browser with Web Locks support is required.
- The server remains local-only at `127.0.0.1`; the Player Display is intended for a second screen on the same machine, not remote network clients.
- JSON exports do not include media files. Keep separate media backups. The D&D 5E Compendium does not import remote creature artwork; uncached requests require internet access.
- Alpha software: back up important data before upgrading and report reproducible defects with version, platform and browser information.

See the bundled User Guide, `README.md`, and `CHANGELOG.md` for additional information. Confirm the release date, final artifact license notices and documentation review before tagging and publishing.
