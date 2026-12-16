const { applicationDefault, initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");

const [uid, companyId, role] = process.argv.slice(2);
const allowedRoles = new Set(["employee", "manager", "admin"]);

async function main() {
  if (!uid || !companyId || !allowedRoles.has(role)) {
    console.error("Użycie: node functions/scripts/set-user-claims.js <uid> <companyId> <employee|manager|admin>");
    process.exitCode = 1;
    return;
  }

  initializeApp({ credential: applicationDefault() });
  const auth = getAuth();
  const user = await auth.getUser(uid);
  const claims = {
    ...(user.customClaims || {}),
    companyId,
    role
  };

  await auth.setCustomUserClaims(uid, claims);
  console.log(`Ustawiono role ${role} dla UID ${uid} w firmie ${companyId}.`);
  console.log("Użytkownik musi odświeżyć token logowania, aby otrzymać nowe uprawnienia.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
