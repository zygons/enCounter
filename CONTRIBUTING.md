# Contributing to enCounter

Thank you for considering a contribution.

## License for contributions

Unless explicitly agreed otherwise in writing, code, documentation, and other copyrightable material intentionally submitted for inclusion in enCounter is submitted under the project's **MIT License**.

By contributing, you represent that you have the right to submit the contribution under those terms.

## Development expectations

- Do not commit user backups, exports, imports, saved campaign data, or personal files.
- Do not commit generated `build`, `dist`, or `release` folders.
- Keep version identifiers centralized where practical.
- Preserve existing license and copyright notices.
- Test both the DM Console and Player Display when changing shared data or synchronization behavior.
- If a change is platform-specific, state whether it was tested on Windows, Linux, or both.

## Regression testing

Run from the repository root before submitting code changes:

```bash
node --test tests/*.test.js
python -m unittest discover -s tests -p "test_*.py" -v
```

- Report pass, fail and skip counts, the operating system and browser used. A Windows symbolic-link privilege skip is acceptable when explained; do not silently ignore other failures.
- Add regression coverage for corrected defects. For persistence and backup changes, use synthetic records and isolated temporary databases or directories, not live campaign data.
- For changes affecting IndexedDB imports, saves or exports, use the appropriate interactive `tests/check_*_browser.py` check and verify both its pass count and cleanup message.
- For audio changes, also run `node --test tests/audio-fade-reliability.test.js tests/combat-event-sound-triggers.test.js` and manually verify playback, mute, transitions and event assignments.
- For shared state and interface changes, verify DM Console ownership, Player Display privacy/synchronization, and relevant themes or window sizes.
- Document any checks that could not be performed. Do not claim that automated tests establish Windows/Linux portable or interactive browser compatibility.
- Keep the User Guide, workflow documentation and Unreleased changelog current when user-visible behavior changes. Leave historical release notes unchanged.

## AI-assisted contributions

AI-assisted development is permitted. If you use a generative AI tool to help prepare code, documentation, tests, or other material, you remain responsible for what you submit.

Review AI-assisted work for correctness, security, originality, and license compatibility before submitting it. Do not submit material you do not have the right to contribute under the MIT License.

## Pull requests

A useful pull request should explain what changed, why it changed, and how it was tested. Keep unrelated changes separate when practical.
