const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue, getFirestore } = require("firebase-admin/firestore");

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST || "";
const isLoopback = (host) => host === "localhost" || host.startsWith("localhost:") || host === "127.0.0.1" || host.startsWith("127.0.0.1:");

if (projectId !== "leavemanager-a31a2" ||
    !isLoopback(authEmulator) || !isLoopback(firestoreEmulator)) {
  console.error("Odmowa: seed wymaga lokalnych emulatorów Auth i Firestore na localhost/127.0.0.1 oraz projektu leavemanager-a31a2.");
  console.error("Dane nigdy nie mogą być kierowane do zdalnego Firebase.");
  process.exit(1);
}

initializeApp({ projectId });
const auth = getAuth();
const db = getFirestore();
const companyId = "demo-company";
const password = "TestOnly-2026!";

function dateOffset(offset) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date());
  const today = `${parts.find((part) => part.type === "year").value}-${parts.find((part) => part.type === "month").value}-${parts.find((part) => part.type === "day").value}`;
  const date = new Date(`${today}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function addCalendarDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function nextWorkday(dateValue) {
  let date = addCalendarDays(dateValue, 1);
  while ([0, 6].includes(new Date(`${date}T00:00:00.000Z`).getUTCDay())) {
    date = addCalendarDays(date, 1);
  }
  return date;
}

function workdayOffset(offset) {
  let date = dateOffset(offset);
  while ([0, 6].includes(new Date(`${date}T00:00:00.000Z`).getUTCDay())) {
    date = addCalendarDays(date, 1);
  }
  return date;
}

const accounts = [
  { key: "admin", email: "admin@leavemanager.test", name: "Testowy Administrator", role: "admin", department: "", managerUid: "" },
  { key: "manager", email: "manager@leavemanager.test", name: "Testowy Kierownik", role: "manager", department: "Produkcja", managerUid: "" },
  { key: "manager2", email: "manager2@leavemanager.test", name: "Drugi Kierownik Testowy", role: "manager", department: "Produkcja", managerUid: "" },
  { key: "employee1", email: "pracownik1@leavemanager.test", name: "Anna Testowa", role: "employee", department: "Produkcja", managerKey: "manager" },
  { key: "employee2", email: "pracownik2@leavemanager.test", name: "Jan Testowy", role: "employee", department: "Produkcja", managerKey: "manager" },
  { key: "outsider", email: "pracownik-inna-firma@leavemanager.test", name: "Piotr Inna Firma", role: "employee", department: "Administracja", companyId: "other-company" },
  { key: "unverified", email: "niezweryfikowany@leavemanager.test", name: "Użytkownik Niezweryfikowany", role: "employee", department: "Produkcja", emailVerified: false }
];


function addCalendarDays(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function nextWorkday(dateValue) {
  let date = addCalendarDays(dateValue, 1);
  while ([0, 6].includes(new Date(`${date}T00:00:00.000Z`).getUTCDay())) {
    date = addCalendarDays(date, 1);
  }
  return date;
}

function workdayOffset(offset) {
  let date = dateOffset(offset);
  while ([0, 6].includes(new Date(`${date}T00:00:00.000Z`).getUTCDay())) {
    date = addCalendarDays(date, 1);
  }
  return date;
}

async function getOrCreateAccount(account) {
  let user;
  try {
    user = await auth.getUserByEmail(account.email);
    user = await auth.updateUser(user.uid, { password, emailVerified: account.emailVerified !== false, disabled: false, displayName: account.name });
  } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
    user = await auth.createUser({
      email: account.email,
      password,
      emailVerified: account.emailVerified !== false,
      displayName: account.name,
      disabled: false
    });
  }
  await auth.setCustomUserClaims(user.uid, { companyId: account.companyId || companyId, role: account.role });
  return user;
}

async function main() {
  const users = {};
  for (const account of accounts) users[account.key] = await getOrCreateAccount(account);

  await db.collection("companies").doc(companyId).set({
    name: "Firma demonstracyjna",
    createdAt: FieldValue.serverTimestamp()
  }, { merge: true });

  await db.collection("companies").doc("other-company").set({
    name: "Druga firma testowa",
    createdAt: FieldValue.serverTimestamp()
  }, { merge: true });

  await db.collection("departments").doc("demo-production").set({
    companyId, name: "Produkcja", active: true,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
  });

  for (const account of accounts.filter((item) => item.role !== "admin")) {
    const uid = users[account.key].uid;
    const managerUid = account.managerKey ? users[account.managerKey].uid : "";
    const accountCompanyId = account.companyId || companyId;
    await db.collection("employees").doc(uid).set({
      companyId: accountCompanyId,
      displayName: account.name,
      department: account.department,
      managerUid,
      role: account.role,
      active: true,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    await db.collection("leaveBalances").doc(uid).set({
      companyId: accountCompanyId,
      annualLimit: 26,
      availableDays: 26,
      usedDays: 0,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  }

  const sampleRequest = db.collection("leaveRequests").doc("demo-pending-request");
  await sampleRequest.set({
    companyId,
    employeeUid: users.employee1.uid,
    managerUid: users.manager.uid,
    startDate: workdayOffset(2),
    endDate: nextWorkday(workdayOffset(2)),
    workingDays: 2,
    note: "Przykładowy wniosek do testu panelu kierownika.",
    status: "pending",
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });

  console.log("\nUtworzono/odświeżono konta WYŁĄCZNIE w emulatorze:");
  for (const account of accounts) {
    console.log(account.role + " | " + account.email + " | " + password + " | UID: " + users[account.key].uid);
  }
  console.log("\nFirma: " + companyId);
  console.log("Dodano profile i salda pracowników w dwóch odizolowanych firmach oraz przykładowy wniosek.");
  console.log("Te konta nie istnieją w produkcyjnym Firebase i nie można ich tam użyć.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
