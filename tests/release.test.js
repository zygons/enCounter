/*
 * Copyright (C) 2026 Zygons
 * SPDX-License-Identifier: MIT
 * This file is part of enCounter. See LICENSE for the full license terms.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

function releaseVersion() {
  const match = read("docs/VERSION.txt").match(/^Version:\s*(\S+)/m);
  assert.ok(match, "docs/VERSION.txt must contain a Version line");
  return match[1];
}

test("release-facing version references match docs/VERSION.txt", () => {
  const version = releaseVersion();

  assert.match(
    read("programs/app/js/core/config.js"),
    new RegExp(`ENC\\.APP_VERSION = "${version.replaceAll(".", "\\.")}"`),
  );
  assert.match(read("programs/launcher.py"), new RegExp(`APP_VERSION = "${version.replaceAll(".", "\\.")}"`));
  assert.match(read("programs/app/index.html"), new RegExp(`v${version.replaceAll(".", "\\.")}`));
  assert.match(read("programs/app/display.html"), new RegExp(`v${version.replaceAll(".", "\\.")}`));
  const windowsVersionInfo = read("programs/enCounter_version_info.txt");
  assert.match(windowsVersionInfo, new RegExp(version.replaceAll(".", "\\.")));

  const versionParts = version.match(/^(\d+)\.(\d+)\.(\d+)-alpha\.(\d+)$/);
  assert.ok(versionParts, "release version must match MAJOR.MINOR.PATCH-alpha.N");
  const numericVersion = versionParts.slice(1).map(Number).join(", ");
  assert.match(windowsVersionInfo, new RegExp(`filevers=\\(${numericVersion}\\)`));
  assert.match(windowsVersionInfo, new RegExp(`prodvers=\\(${numericVersion}\\)`));

  assert.match(read("docs/LEGAL.html"), new RegExp(version.replaceAll(".", "\\.")));
  assert.ok(read("README.md").includes("**Current development version:** `" + version + "`"));
});

test("build scripts derive package version from docs/VERSION.txt", () => {
  assert.match(read("Build enCounter Windows.bat"), /docs\\VERSION\.txt/);
  assert.match(read("Build enCounter Linux.sh"), /docs\/VERSION\.txt/);
});

test("Windows release copies the User Guide from docs", () => {
  assert.match(
    read("Build enCounter Windows.bat"),
    /docs\\enCounter User Guide\.pdf/,
  );
});

test("gitignore contains no Markdown code fences", () => {
  const gitignore = read(".gitignore");
  assert.equal(gitignore.includes("```"), false);
});

test("both browser pages use the release version on every local script and stylesheet", () => {
  for (const page of ["index.html", "display.html"]) {
    const html = read("programs/app/" + page);
    const assets = [...html.matchAll(/(?:src|href)="((?:js|css)\/[^"?]+\.(?:js|css))(?:\?([^"\s]+))?"/g)];
    assert.ok(assets.length >= 10, `${page}: local assets missing`);
    for (const [, asset, query] of assets) {
      assert.equal(query, `v=${releaseVersion()}`, `${page}: stale cache key for ${asset}`);
      assert.ok(fs.existsSync(path.join(root, "programs/app", asset)), `${page}: missing ${asset}`);
    }
  }
});

test("Alpha 4 retains the Alpha 3 database, backup and synchronization identifiers", () => {
  const config = read("programs/app/js/core/config.js");
  assert.match(config, /ENC\.DB_NAME = "enCounterAlphaDB";/);
  assert.match(config, /ENC\.DB_VERSION = 3;/);
  assert.match(config, /ENC\.CHANNEL_NAME = "enCounter-sync-alpha";/);
  assert.match(config, /ENC\.SYNC_FALLBACK_KEY = "enCounter-sync-alpha-fallback";/);
  assert.match(config, /ENC\.UI_GENERATION = 3;/);
  assert.match(read("programs/launcher.py"), /^BACKUP_SCHEMA_VERSION = 3$/m);
});
