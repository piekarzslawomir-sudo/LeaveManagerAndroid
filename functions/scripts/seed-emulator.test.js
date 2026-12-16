const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const seedScript = path.join(__dirname, "seed-emulator.js");
const baseEnv = {
  ...process.env,
  GCLOUD_PROJECT: "leavemanager-a31a2",
  GOOGLE_CLOUD_PROJECT: "",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080"
};

function runSeed(overrides = {}) {
  return spawnSync(process.execPath, [seedScript], {
    encoding: "utf8",
    env: { ...baseEnv, ...overrides }
  });
}

test("emulator seed refuses to run without an explicit project", () => {
  const result = runSeed({ GCLOUD_PROJECT: "", GOOGLE_CLOUD_PROJECT: "" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Odmowa/);
});

test("emulator seed refuses a different Firebase project", () => {
  const result = runSeed({ GCLOUD_PROJECT: "production-other-project" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Odmowa/);
});

test("emulator seed refuses a remote Auth endpoint", () => {
  const result = runSeed({ FIREBASE_AUTH_EMULATOR_HOST: "firebase.google.com:9099" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Odmowa/);
});

test("emulator seed refuses a remote Firestore endpoint", () => {
  const result = runSeed({ FIRESTORE_EMULATOR_HOST: "firestore.googleapis.com:8080" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Odmowa/);
});

test("emulator seed refuses a missing emulator endpoint", () => {
  const result = runSeed({ FIRESTORE_EMULATOR_HOST: "" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Odmowa/);
});
