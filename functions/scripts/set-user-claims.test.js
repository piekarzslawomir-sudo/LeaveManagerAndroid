const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");

const script = path.join(__dirname, "set-user-claims.js");

function runWith(envOverrides) {
  const env = {
    ...process.env,
    GCLOUD_PROJECT: "",
    GOOGLE_CLOUD_PROJECT: "",
    FIREBASE_AUTH_EMULATOR_HOST: "",
    FIRESTORE_EMULATOR_HOST: "",
    ...envOverrides
  };
  return spawnSync(process.execPath, [script, "test-uid", "demo-company", "admin"], {
    env,
    encoding: "utf8"
  });
}

test("role provisioning refuses to run without an explicit project", () => {
  const result = runWith({});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Odmowa/);
});

test("role provisioning refuses a different Firebase project", () => {
  const result = runWith({ GCLOUD_PROJECT: "some-other-project" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Odmowa/);
});

test("role provisioning refuses to run when Auth emulator is configured", () => {
  const result = runWith({
    GCLOUD_PROJECT: "leavemanager-a31a2",
    FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099"
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Odmowa/);
});

test("role provisioning refuses to run when Firestore emulator is configured", () => {
  const result = runWith({
    GCLOUD_PROJECT: "leavemanager-a31a2",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080"
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Odmowa/);
});

test("role provisioning validates arguments before initializing Firebase", () => {
  const env = {
    ...process.env,
    GCLOUD_PROJECT: "leavemanager-a31a2",
    GOOGLE_CLOUD_PROJECT: "",
    FIREBASE_AUTH_EMULATOR_HOST: "",
    FIRESTORE_EMULATOR_HOST: ""
  };
  const result = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Użycie:/);
});
