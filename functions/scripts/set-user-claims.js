const { applicationDefault, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

const [uid, companyId, role] = process.argv.slice(2);
const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
const allowedRoles = new Set(["employee", "manager", "admin"]);
const validCompanyId = typeof companyId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(companyId);

async function main() {
  if (projectId !== "leavemanager-a31a2" ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("Odmowa: ustaw GCLOUD_PROJECT=leavemanager-a31a2 i usuń zmienne emulatorów. Skrypt jest przeznaczony wyłącznie do jawnie wskazanego projektu Firebase.");
  }
  if (!uid || uid.length > 128 || !validCompanyId || !allowedRoles.has(role)) {
    throw new Error("Użycie: node functions/scripts/set-user-claims.js <uid> <companyId> <employee|manager|admin>");
  }

  initializeApp({ credential: applicationDefault(), projectId });
  const auth = getAuth();
  const user = await auth.getUser(uid);
  if (!user.emailVerified || user.disabled) {
    throw new Error("Nie można przypisać roli: konto musi mieć potwierdzony adres e-mail i być aktywne.");
  }

  const claims = {
    ...(user.customClaims || {}),
    companyId,
    role
  };
  await auth.setCustomUserClaims(uid, claims);
  console.log(`Ustawiono role ${role} dla UID ${uid} w firmie ${companyId} w projekcie ${projectId}.`);
  console.log("Użytkownik musi odświeżyć token logowania, aby otrzymać nowe uprawnienia.");
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
