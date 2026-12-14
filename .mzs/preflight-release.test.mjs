import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import {
  assertFleetUpdateRouting,
  fleetUpdateBrowserTests,
  fleetUpdateTests,
  smokeCli,
} from "./preflight-release.mjs";

const version = "0.0.39-nightly.20260907.1325.mzs.r123456abcdef";
function fixture(test, source) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-smoke-test-"));
  test.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  NodeFS.mkdirSync(NodePath.join(root, "apps/server/dist"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, "apps/server/dist/bin.mjs"), source);
  return NodePath.join(root, "apps/server/dist/bin.mjs");
}
const cli = `console.log(process.argv.includes("--version") ? "t3 v${version}" : "USAGE t3");`;

NodeTest.test("accepts CLI commands with and without a configured home", (test) => {
  smokeCli(fixture(test, cli), version);
});

NodeTest.test("allows the CLI compile cache outside the runtime home", (test) => {
  smokeCli(
    fixture(
      test,
      `import fs from "node:fs";
import path from "node:path";
fs.mkdirSync(path.join(process.env.XDG_CACHE_HOME, "t3code", "compile-cache"), { recursive: true });
${cli}`,
    ),
    version,
  );
});

NodeTest.test("rejects correct version output followed by launcher startup failure", (test) => {
  const root = fixture(
    test,
    `${cli}
    console.error("[service-launcher] T3CODE_HOME is required");
    process.exitCode = 1;`,
  );
  NodeAssert.throws(() => smokeCli(root, version), /CLI --version failed.*T3CODE_HOME/);
});

NodeTest.test("rejects launcher state writes even with a successful exit", (test) => {
  const root = fixture(
    test,
    `${cli}
    if (process.env.T3CODE_HOME) {
      const fs = await import("node:fs");
      fs.mkdirSync(process.env.T3CODE_HOME);
    }`,
  );
  NodeAssert.throws(() => smokeCli(root, version), /wrote runtime state/);
});

NodeTest.test("rejects wrong versions and missing help", (test) => {
  NodeAssert.throws(
    () => smokeCli(fixture(test, 'console.log("v0.0.0");'), version),
    /version mismatch/,
  );
  NodeAssert.throws(
    () =>
      smokeCli(
        fixture(test, `if (process.argv.includes("--version")) console.log("t3 v${version}");`),
        version,
      ),
    /help missing usage/,
  );
});

NodeTest.test("release preflight cannot omit fleet update behavior tests", () => {
  const source = NodeFS.readFileSync(new URL("./preflight-release.mjs", import.meta.url), "utf8");
  NodeAssert.match(source, /assertFleetUpdateRouting\(root\);/);
  NodeAssert.match(source, /new Set\(\[\.\.\.manifest.tests, \.\.\.fleetUpdateTests\]\)/);
  NodeAssert.ok(fleetUpdateTests.includes("apps/server/src/cloud/selfUpdate.test.ts"));
  NodeAssert.ok(
    fleetUpdateBrowserTests.includes("src/components/ServerUpdateAction.browser.test.tsx"),
  );
  NodeAssert.match(source, /"--project", "browser", \.\.\.fleetUpdateBrowserTests/);
});

NodeTest.test("release rejects missing fleet routing before dependencies or builds", (test) => {
  const root = NodePath.dirname(NodePath.dirname(NodePath.dirname(fixture(test, cli))));
  NodeAssert.throws(() => assertFleetUpdateRouting(root), /ENOENT/);
  const shared = NodePath.join(root, "packages/shared/src");
  NodeFS.mkdirSync(shared, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(shared, "fleetRelease.ts"),
    'export const cliReleaseDownloadBaseUrl = () => "https://registry.npmjs.org/t3";',
  );
  NodeAssert.throws(() => assertFleetUpdateRouting(root), /Fleet update routing missing/);
});

function writeRoutingFixture(root) {
  const files = {
    "packages/shared/src/fleetRelease.ts": "msegec/t3code_rookie",
    "packages/shared/src/cliRelease.ts":
      "FLEET_RELEASE_BASE_URL FLEET_RELEASE_REPOSITORY cliReleaseDownloadBaseUrl",
    "apps/server/src/cloud/pinnedRuntime.ts": "cliReleaseAssetUrl",
    "packages/ssh/src/tunnel.ts": "cliReleaseDownloadBaseUrl",
    "apps/server/src/cloud/selfUpdate.ts":
      "ensurePinnedRuntimeInstalled({ launcher.requestUpdate({ targetVersion",
    "apps/web/src/components/ServerUpdateAction.tsx": "serverEnvironment.updateServer",
    "apps/web/src/components/sidebar/SidebarUpdatePill.tsx":
      ".downloadUpdate() installDesktopUpdate(bridge, expectedVersion) DesktopUpdateStatusIcon",
    "apps/web/src/components/desktopUpdate.logic.ts": ".installUpdate(expectedVersion)",
    "scripts/build-desktop-artifact.ts": "T3CODE_DESKTOP_UPDATE_REPOSITORY",
    ...Object.fromEntries(fleetUpdateTests.map((file) => [file, ""])),
    ...Object.fromEntries(fleetUpdateBrowserTests.map((file) => [`apps/web/${file}`, ""])),
    "manifest.json": JSON.stringify({ tests: ["selected.test.ts", fleetUpdateTests[0]] }),
  };
  for (const [file, contents] of Object.entries(files)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, file), contents);
  }
}

for (const failedStage of ["typecheck", "electron", "tests"]) {
  NodeTest.test(`release stops at ${failedStage} before expensive downstream work`, (test) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-preflight-order-"));
    test.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
    writeRoutingFixture(root);
    NodeFS.writeFileSync(
      NodePath.join(root, "vp"),
      `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("commands.jsonl", JSON.stringify(args) + "\\n");
if (args.includes(${JSON.stringify({ typecheck: "check", electron: "ensure:electron", tests: "test" }[failedStage])})) {
  process.exitCode = 7;
}
`,
      { mode: 0o755 },
    );
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [
        NodeURL.fileURLToPath(new URL("./preflight-release.mjs", import.meta.url)),
        root,
        NodePath.join(root, "manifest.json"),
        version,
      ],
      {
        env: { ...process.env, PATH: `${root}${NodePath.delimiter}${process.env.PATH}` },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    NodeAssert.equal(result.status, 1, result.stderr);
    NodeAssert.match(result.stderr, /vp failed: 7/);
    const commands = NodeFS.readFileSync(NodePath.join(root, "commands.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    NodeAssert.equal(commands.length, { typecheck: 2, electron: 3, tests: 4 }[failedStage]);
    NodeAssert.deepEqual(commands[0], ["i", "--frozen-lockfile", "--ignore-scripts"]);
    NodeAssert.deepEqual(commands[1], [
      "exec", "effect-tsgo", "vp", "check", "--no-fmt",
      "apps/server", "apps/web", "apps/desktop", "apps/mobile",
      "packages/contracts", "packages/client-runtime", "packages/shared", "scripts",
    ]);
    if (failedStage !== "typecheck") {
      NodeAssert.deepEqual(commands[2], ["run", "--filter", "@t3tools/desktop", "ensure:electron"]);
    }
    if (failedStage === "tests") {
      NodeAssert.deepEqual(commands[3], ["test", "run", "selected.test.ts", ...fleetUpdateTests]);
    }
    NodeAssert.doesNotMatch(result.stderr, /fleet_phase=preflight_(version|build|cli|package)/);
    NodeAssert.doesNotMatch(result.stderr, /fleet_preflight=passed/);
  });
}

NodeTest.test("tests read the unstamped versions and the build reads the stamp", (test) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-preflight-stamp-"));
  test.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    NodeChildProcess.execFileSync(
      "git",
      ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { encoding: "utf8" },
    );
  writeRoutingFixture(root);
  const serverPackage = NodePath.join(root, "apps/server/package.json");
  NodeFS.writeFileSync(serverPackage, JSON.stringify({ version: "0.1.7" }));
  NodeFS.writeFileSync(NodePath.join(root, ".gitignore"), "commands.jsonl\nvp\ndist/\n");
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "base");
  NodeFS.writeFileSync(serverPackage, JSON.stringify({ version }));
  git("commit", "--quiet", "-am", `chore(release): stamp ${version}`);
  NodeFS.writeFileSync(
    NodePath.join(root, "vp"),
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const root = ${JSON.stringify(root)};
const args = process.argv.slice(2);
const { version } = JSON.parse(fs.readFileSync(path.join(root, "apps/server/package.json"), "utf8"));
fs.appendFileSync(path.join(root, "commands.jsonl"), JSON.stringify({ args, version }) + "\\n");
if (args.includes("build:desktop:bundle")) {
  fs.mkdirSync(path.join(root, "apps/server/dist"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "apps/server/dist/bin.mjs"),
    \`console.log(process.argv.includes("--version") ? "t3 v\${version}" : "USAGE t3");\`,
  );
}
`,
    { mode: 0o755 },
  );
  const result = NodeChildProcess.spawnSync(
    process.execPath,
    [
      NodeURL.fileURLToPath(new URL("./preflight-release.mjs", import.meta.url)),
      root,
      NodePath.join(root, "manifest.json"),
      version,
    ],
    {
      env: { ...process.env, PATH: `${root}${NodePath.delimiter}${process.env.PATH}` },
      encoding: "utf8",
      timeout: 10_000,
    },
  );
  NodeAssert.equal(result.status, 0, result.stderr);
  const calls = NodeFS.readFileSync(NodePath.join(root, "commands.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const versionAt = (match) => calls.find(({ args }) => match(args))?.version;
  NodeAssert.equal(versionAt((args) => args[0] === "test" && !args.includes("browser")), "0.1.7");
  NodeAssert.equal(versionAt((args) => args.includes("browser")), "0.1.7");
  NodeAssert.equal(versionAt((args) => args.includes("build:desktop:bundle")), version);
  NodeAssert.equal(git("status", "--porcelain"), "");
});
