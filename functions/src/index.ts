import { countWorkingDays, dateKey, overlaps } from "./leaveDomain";
import { canReceiveNotification } from "./notificationEligibility";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getMessaging } from "firebase-admin/messaging";
import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
setGlobalOptions({ region: "europe-west1", maxInstances: 10 });

const db = getFirestore();
const auth = getAuth();

async function withEmployeeAdminLock<T>(uid: string, operation: () => Promise<T>): Promise<T> {
  const lockRef = db.collection("employeeAdminLocks").doc(encodeURIComponent(uid));
  const lockToken = randomUUID();
  const now = Date.now();

  // Auth and Firestore cannot participate in one atomic transaction. Serialize
  // all administrator mutations for one employee while the two systems are reconciled.
  // Callable functions have a bounded execution time; the lease also permits recovery
  // if an invocation is terminated before its finally block can release the lock.
  await db.runTransaction(async (transaction) => {
    const lockSnapshot = await transaction.get(lockRef);
    const lockedAtMs = Number(lockSnapshot.data()?.lockedAtMs ?? 0);
    if (lockSnapshot.exists && now - lockedAtMs < 120_000) {
      throw new HttpsError(
        "aborted",
        "To konto jest właśnie modyfikowane przez innego administratora. Spróbuj ponownie za chwilę."
      );
    }
    transaction.set(lockRef, { token: lockToken, lockedAtMs: now });
  });

  try {
    return await operation();
  } finally {
    await db.runTransaction(async (transaction) => {
      const lockSnapshot = await transaction.get(lockRef);
      if (lockSnapshot.data()?.token === lockToken) {
        transaction.delete(lockRef);
      }
    });
  }
}

function fcmTokenId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function notifyUser(
  uid: string,
  title: string,
  body: string,
  data: Record<string, string>
): Promise<void> {
  // The Firebase Emulator Suite has no FCM emulator. Keep integration tests offline.
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  try {
    // Device tokens can outlive an account's active session. Re-check the recipient's
    // live Auth state and employee profile before sending any notification.
    const recipient = await auth.getUser(uid);
    const recipientClaims = recipient.customClaims ?? {};
    const recipientProfile = await db.collection("employees").doc(uid).get();
    const profile = recipientProfile.data();
    if (!canReceiveNotification({
      disabled: recipient.disabled,
      emailVerified: recipient.emailVerified,
      role: recipientClaims.role,
      companyId: recipientClaims.companyId,
      profileExists: recipientProfile.exists,
      profileActive: profile?.active,
      profileRole: profile?.role,
      profileCompanyId: profile?.companyId
    })) return;

    const snapshot = await db.collection("userDevices").doc(uid).collection("tokens").get();
    const entries = snapshot.docs
      .map((doc) => ({ ref: doc.ref, token: String(doc.data().token ?? "") }))
      .filter((entry) => entry.token.length > 0);

    for (let offset = 0; offset < entries.length; offset += 500) {
      const chunk = entries.slice(offset, offset + 500);
      const result = await getMessaging().sendEachForMulticast({
        tokens: chunk.map((entry) => entry.token),
        notification: { title, body },
        data
      });
      const cleanup = db.batch();
      let hasInvalidTokens = false;
      result.responses.forEach((response, index) => {
        if (!response.success &&
            ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(response.error?.code ?? "")) {
          cleanup.delete(chunk[index].ref);
          hasInvalidTokens = true;
        }
      });
      if (hasInvalidTokens) await cleanup.commit();
    }
  } catch (error) {
    // A push failure must never roll back a leave request or its balance transaction.
    console.warn("Nie udało się wysłać powiadomienia push.", error);
  }
}

export const registerFcmToken = onCall(async (request) => {
  const user = await requireUser(request);
  const token = typeof (request.data as Record<string, unknown> | undefined)?.token === "string"
    ? String((request.data as Record<string, unknown>).token).trim()
    : "";
  if (token.length < 20 || token.length > 4096) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy token urządzenia.");
  }
  await db.collection("userDevices").doc(user.uid).collection("tokens").doc(fcmTokenId(token)).set({
    token,
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { status: "registered" };
});

export const unregisterFcmToken = onCall(async (request) => {
  const user = await requireUser(request);
  const token = typeof (request.data as Record<string, unknown> | undefined)?.token === "string"
    ? String((request.data as Record<string, unknown>).token).trim()
    : "";
  if (token.length < 20 || token.length > 4096) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy token urządzenia.");
  }
  await db.collection("userDevices").doc(user.uid).collection("tokens").doc(fcmTokenId(token)).delete();
  return { status: "unregistered" };
});

type UserContext = {
  uid: string;
  companyId: string;
  role: string;
};

async function requireUser(request: CallableRequest<unknown>): Promise<UserContext> {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Zaloguj się, aby wykonać tę operację.");
  }
  if (request.auth.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "Potwierdź adres e-mail przed korzystaniem z aplikacji.");
  }

  const companyId = String(request.auth.token.companyId ?? "");
  const role = String(request.auth.token.role ?? "");
  if (!companyId || !["employee", "manager", "admin"].includes(role)) {
    throw new HttpsError("permission-denied", "Konto nie ma przypisanej firmy lub roli.");
  }

  // ID tokens can remain valid after an account is disabled or its claims change.
  // Check live Auth state and the employee profile before every callable operation.
  const authUser = await auth.getUser(request.auth.uid);
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "Konto zostało dezaktywowane przez administratora.");
  }
  const liveClaims = authUser.customClaims ?? {};
  if (String(liveClaims.companyId ?? "") !== companyId ||
      String(liveClaims.role ?? "") !== role) {
    throw new HttpsError("permission-denied", "Uprawnienia konta uległy zmianie. Zaloguj się ponownie.");
  }
  if (role !== "admin") {
    const employee = await db.collection("employees").doc(request.auth.uid).get();
    if (!employee.exists || employee.data()?.companyId !== companyId ||
        employee.data()?.active !== true || employee.data()?.role !== role) {
      throw new HttpsError("permission-denied", "Konto pracownika jest nieaktywne lub dane profilu nie zgadzają się z uprawnieniami logowania.");
    }
  }

  return { uid: request.auth.uid, companyId, role };
}

function parseDateOnly(value: unknown, fieldName: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpsError("invalid-argument", `Pole ${fieldName} musi mieć format RRRR-MM-DD.`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpsError("invalid-argument", `Nieprawidłowa data w polu ${fieldName}.`);
  }
  return parsed;
}



function warsawToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export const submitLeaveRequest = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "employee" && user.role !== "manager") {
    throw new HttpsError("permission-denied", "Wniosek może złożyć konto pracownika.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const start = parseDateOnly(data.startDate, "startDate");
  const end = parseDateOnly(data.endDate, "endDate");
  const startDate = dateKey(start);
  const endDate = dateKey(end);

  if (endDate < startDate) {
    throw new HttpsError("invalid-argument", "Data końcowa nie może być wcześniejsza niż początkowa.");
  }
  if (startDate < warsawToday()) {
    throw new HttpsError("invalid-argument", "Nie można składać wniosku z datą z przeszłości.");
  }
  if ((end.getTime() - start.getTime()) / 86_400_000 > 366) {
    throw new HttpsError("invalid-argument", "Zakres wniosku nie może przekraczać 367 dni.");
  }

  const note = typeof data.note === "string" ? data.note.trim() : "";
  if (note.length > 500) {
    throw new HttpsError("invalid-argument", "Uwagi mogą mieć maksymalnie 500 znaków.");
  }

  const employeeRef = db.collection("employees").doc(user.uid);
  const balanceRef = db.collection("leaveBalances").doc(user.uid);
  const requestsQuery = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("employeeUid", "==", user.uid);
  const holidaysQuery = db.collection("holidays").where("companyId", "==", user.companyId);
  // A company-scoped revision fence makes a concurrent holiday edit invalidate
  // this transaction's day-count snapshot without serializing all employees.
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const newRequestRef = db.collection("leaveRequests").doc();
  const auditRef = db.collection("auditLogs").doc();

  const result = await db.runTransaction(async (transaction) => {
    const [employeeSnap, balanceSnap, requestsSnap, holidaysSnap, holidayLockSnap] = await Promise.all([
      transaction.get(employeeRef),
      transaction.get(balanceRef),
      transaction.get(requestsQuery),
      transaction.get(holidaysQuery),
      transaction.get(holidayLockRef)
    ]);
    // Reading the revision fence in this transaction is essential: a holiday
    // edit increments this document and forces a retry with a fresh holiday set.
    void holidayLockSnap;

    if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId || employeeSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil pracownika jest nieaktywny lub nieprawidłowy.");
    }
    const employee = employeeSnap.data()!;
    const managerUid = String(employee.managerUid ?? "");
    if (user.role === "employee" && !managerUid) {
      throw new HttpsError("failed-precondition", "Pracownik nie ma przypisanego kierownika.");
    }
    // A manager without a superior may submit a request for admin approval.
    if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
      throw new HttpsError("failed-precondition", "Nie znaleziono salda urlopowego pracownika.");
    }

    const existing = requestsSnap.docs
      .map((doc) => doc.data())
      .filter((item) => item.status === "pending" || item.status === "approved");

    if (existing.some((item) =>
      typeof item.startDate === "string" &&
      typeof item.endDate === "string" &&
      overlaps(startDate, endDate, item.startDate, item.endDate)
    )) {
      throw new HttpsError("already-exists", "Termin nakłada się na inny aktywny wniosek.");
    }

    const companyHolidays = new Set<string>();
    for (const holidayDoc of holidaysSnap.docs) {
      const holiday = holidayDoc.data();
      if (typeof holiday.date === "string") companyHolidays.add(holiday.date);
    }

    const workingDays = countWorkingDays(start, end, companyHolidays);
    if (workingDays <= 0) {
      throw new HttpsError("invalid-argument", "Wybrany zakres nie zawiera dni roboczych.");
    }

    const balance = balanceSnap.data()!;
    const availableDays = Number(balance.availableDays);
    if (!Number.isInteger(availableDays) || availableDays < 0) {
      throw new HttpsError("data-loss", "Saldo pracownika zawiera nieprawidłową liczbę dostępnych dni.");
    }
    const pendingRequests = existing.filter((item) => item.status === "pending");
    const pendingValues = pendingRequests.map((item) => Number(item.workingDays));
    if (pendingValues.some((days) => !Number.isInteger(days) || days <= 0)) {
      throw new HttpsError("data-loss", "Istniejący wniosek oczekujący zawiera nieprawidłową liczbę dni.");
    }
    const pendingDays = pendingValues.reduce((sum, days) => sum + days, 0);
    if (workingDays > availableDays - pendingDays) {
      throw new HttpsError("failed-precondition", "Brak wystarczającego dostępnego limitu urlopu.");
    }

    // Serialize submissions for this employee. Firestore transactions do not
    // provide a predicate lock for an empty query result, so two simultaneous
    // overlapping submissions could otherwise both pass the overlap check.
    // Updating the employee document makes concurrent submissions conflict;
    // the retried transaction then observes the request created by the winner.
    transaction.update(employeeRef, {
      leaveRequestRevision: FieldValue.increment(1)
    });

    transaction.create(newRequestRef, {
      companyId: user.companyId,
      employeeUid: user.uid,
      managerUid,
      startDate,
      endDate,
      workingDays,
      note,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.create(auditRef, {
      companyId: user.companyId,
      actorUid: user.uid,
      action: "leave_request_submitted",
      targetId: newRequestRef.id,
      createdAt: FieldValue.serverTimestamp()
    });

    return { requestId: newRequestRef.id, workingDays, managerUid };
  });

  if (result.managerUid) {
    await notifyUser(result.managerUid, "Nowy wniosek urlopowy", "Otrzymałeś nowy wniosek do rozpatrzenia.", {
      type: "leave_request_submitted", requestId: result.requestId
    });
  }
  return { requestId: result.requestId, workingDays: result.workingDays, status: "pending" };
});

export const getMyLeaveData = onCall(async (request) => {
  const user = await requireUser(request);
  const employeeRef = db.collection("employees").doc(user.uid);
  const balanceRef = db.collection("leaveBalances").doc(user.uid);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }
  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let requestsQuery = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("employeeUid", "==", user.uid)
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        cursorData?.employeeUid !== user.uid) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do historii tego pracownika.");
    }
    requestsQuery = requestsQuery.startAfter(cursorSnapshot);
  }
  const [employeeSnap, balanceSnap, requestsSnap] = await Promise.all([
    employeeRef.get(),
    balanceRef.get(),
    requestsQuery.limit(pageSize + 1).get()
  ]);

  if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId ||
      employeeSnap.data()?.active !== true) {
    throw new HttpsError("failed-precondition", "Konto oczekuje na aktywację przez administratora firmy.");
  }
  if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
    throw new HttpsError("failed-precondition", "Administrator nie skonfigurował jeszcze salda urlopowego.");
  }

  const employee = employeeSnap.data()!;
  const balance = balanceSnap.data()!;
  const hasMore = requestsSnap.docs.length > pageSize;
  const pageDocs = requestsSnap.docs.slice(0, pageSize);
  const requests = pageDocs.map((doc) => {
    const item = doc.data();
    const createdAt = item.createdAt && typeof item.createdAt.toMillis === "function"
      ? item.createdAt.toMillis()
      : null;
    return {
      id: doc.id,
      startDate: item.startDate,
      endDate: item.endDate,
      workingDays: item.workingDays,
      note: item.note ?? "",
      status: item.status,
      createdAt
    };
  });

  return {
    email: request.auth?.token.email ?? "",
    role: user.role,
    employee: {
      displayName: employee.displayName ?? "",
      department: employee.department ?? "",
      managerUid: employee.managerUid ?? ""
    },
    balance: {
      availableDays: Number(balance.availableDays ?? 0),
      usedDays: Number(balance.usedDays ?? 0),
      annualLimit: Number(balance.annualLimit ?? 0)
    },
    requests,
    nextCursor: hasMore ? pageDocs[pageDocs.length - 1].id : null,
    hasMore
  };
});

export const getPendingLeaveRequests = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Lista oczekujących wniosków jest dostępna dla kierownika lub administratora.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }
  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let query = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("status", "==", "pending");
  if (user.role === "manager") {
    query = query.where("managerUid", "==", user.uid);
  }

  let orderedQuery = query
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        cursorData?.status !== "pending" ||
        (user.role === "manager" && cursorData?.managerUid !== user.uid)) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do oczekujących wniosków tego zakresu.");
    }
    orderedQuery = orderedQuery.startAfter(cursorSnapshot);
  }

  const snapshot = await orderedQuery.limit(pageSize + 1).get();
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = snapshot.docs.slice(0, pageSize);
  const employeeUids = [...new Set(pageDocs
    .map((doc) => String(doc.data().employeeUid ?? ""))
    .filter((uid) => uid.length > 0))];
  const employeeRefs = employeeUids.map((uid) => db.collection("employees").doc(uid));
  const employeeSnapshots = employeeRefs.length > 0 ? await db.getAll(...employeeRefs) : [];
  const employeeByUid = new Map(employeeSnapshots.map((employeeSnap) => [
    employeeSnap.id,
    employeeSnap.exists && employeeSnap.data()?.companyId === user.companyId
      ? employeeSnap.data()
      : undefined
  ]));

  const requests = pageDocs.flatMap((doc) => {
    const item = doc.data();
    const employeeUid = String(item.employeeUid ?? "");
    const employee = employeeByUid.get(employeeUid);
    // Keep manager authorization tied to the employee's current assignment,
    // not only the managerUid copied into the leave request.
    if (user.role === "manager" && employee?.managerUid !== user.uid) return [];

    return [{
      id: doc.id,
      employeeUid,
      employeeName: employee?.displayName ?? "Pracownik",
      department: employee?.department ?? "",
      startDate: item.startDate ?? "",
      endDate: item.endDate ?? "",
      workingDays: Number(item.workingDays ?? 0),
      note: item.note ?? "",
      createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
        ? item.createdAt.toMillis()
        : null
    }];
  });
  return {
    requests,
    nextCursor: hasMore ? pageDocs[pageDocs.length - 1].id : null,
    hasMore
  };
});

export const getManagerLeaveRequests = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Lista wniosków jest dostępna dla kierownika lub administratora.");
  }
  const data = (request.data ?? {}) as Record<string, unknown>;
  const requestedStatus = data.status ?? "all";
  const allowedStatuses = ["all", "pending", "approved", "rejected"];
  if (typeof requestedStatus !== "string" || !allowedStatuses.includes(requestedStatus)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy filtr statusu.");
  }
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }

  // Manager visibility follows the employee's current assignment. Historical
  // requests retain their original managerUid for audit purposes, so filtering
  // the query by that snapshot would hide them from a newly assigned manager.
  let query = db.collection("leaveRequests").where("companyId", "==", user.companyId);
  if (requestedStatus !== "all") query = query.where("status", "==", requestedStatus);

  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let orderedQuery = query
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  let scanCursor: FirebaseFirestore.DocumentSnapshot | undefined;
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        (requestedStatus !== "all" && cursorData?.status !== requestedStatus)) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do wybranego zakresu wniosków.");
    }
    scanCursor = cursorSnapshot;
  }

  // Filter by the live employee assignment while scanning, rather than after
  // taking a single raw page. Otherwise reassigned employees' old requests can
  // fill a page and make the manager see an empty page despite older visible
  // requests. The cursor advances only through documents actually scanned.
  const requests: Array<{
    id: string;
    employeeUid: string;
    employeeName: string;
    department: string;
    startDate: string;
    endDate: string;
    workingDays: number;
    note: string;
    status: string;
    createdAt: number | null;
  }> = [];
  let hasMore = false;
  let nextCursor: string | null = null;
  let exhausted = false;

  while (!exhausted && !hasMore) {
    let pageQuery = orderedQuery.limit(100);
    if (scanCursor) pageQuery = pageQuery.startAfter(scanCursor);
    const page = await pageQuery.get();
    if (page.empty) break;

    const employeeUids = [...new Set(page.docs
      .map((doc) => String(doc.data().employeeUid ?? ""))
      .filter((uid) => uid.length > 0))];
    const employeeRefs = employeeUids.map((uid) => db.collection("employees").doc(uid));
    const employeeSnapshots = employeeRefs.length > 0 ? await db.getAll(...employeeRefs) : [];
    const employeeByUid = new Map(employeeSnapshots.map((employeeSnap) => [
      employeeSnap.id,
      employeeSnap.exists && employeeSnap.data()?.companyId === user.companyId
        ? employeeSnap.data()
        : undefined
    ]));

    for (const doc of page.docs) {
      const item = doc.data();
      const employeeUid = String(item.employeeUid ?? "");
      const employee = employeeByUid.get(employeeUid);
      if (user.role === "manager" && employee?.managerUid !== user.uid) {
        scanCursor = doc;
        continue;
      }

      if (requests.length === pageSize) {
        hasMore = true;
        nextCursor = scanCursor?.id ?? null;
        break;
      }

      requests.push({
        id: doc.id,
        employeeUid,
        employeeName: employee?.displayName ?? "Pracownik",
        department: employee?.department ?? "",
        startDate: String(item.startDate ?? ""),
        endDate: String(item.endDate ?? ""),
        workingDays: Number(item.workingDays ?? 0),
        note: String(item.note ?? ""),
        status: String(item.status ?? "pending"),
        createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
          ? item.createdAt.toMillis()
          : null
      });
      scanCursor = doc;
    }

    if (!hasMore) {
      exhausted = page.docs.length < 100;
      if (!exhausted) scanCursor = page.docs[page.docs.length - 1];
    }
  }

  return { requests, nextCursor, hasMore };
});

export const getTeamLeaveCalendar = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Kalendarz nieobecności jest dostępny dla kierownika lub administratora.");
  }
  const month = (request.data as Record<string, unknown> | undefined)?.month;
  if (typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
    throw new HttpsError("invalid-argument", "Miesiąc musi mieć format RRRR-MM.");
  }
  const parsedStart = parseDateOnly(`${month}-01`, "month");
  const nextMonth = new Date(Date.UTC(parsedStart.getUTCFullYear(), parsedStart.getUTCMonth() + 1, 1));
  const monthStart = dateKey(parsedStart);
  const monthEnd = dateKey(new Date(nextMonth.getTime() - 86_400_000));
  let employeesQuery = db.collection("employees")
    .where("companyId", "==", user.companyId)
    .where("active", "==", true);
  if (user.role === "manager") employeesQuery = employeesQuery.where("managerUid", "==", user.uid);
  // Page through the full active team; a fixed limit silently omitted larger teams.
  const employeeByUid = new Map<string, { displayName: string; department: string }>();
  let employeeCursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  while (true) {
    let pageQuery = employeesQuery.orderBy(FieldPath.documentId()).limit(300);
    if (employeeCursor) pageQuery = pageQuery.startAfter(employeeCursor);
    const page = await pageQuery.get();
    for (const doc of page.docs) {
      employeeByUid.set(doc.id, {
        displayName: String(doc.data().displayName ?? "Pracownik"),
        department: String(doc.data().department ?? "")
      });
    }
    if (page.docs.length < 300) break;
    employeeCursor = page.docs[page.docs.length - 1];
  }

  const employeeUids = [...employeeByUid.keys()];
  const requestDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  for (let offset = 0; offset < employeeUids.length; offset += 30) {
    const chunk = employeeUids.slice(offset, offset + 30);
    let requestCursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    while (true) {
      let pageQuery = db.collection("leaveRequests")
        .where("companyId", "==", user.companyId)
        .where("employeeUid", "in", chunk)
        .orderBy(FieldPath.documentId())
        .limit(500);
      if (requestCursor) pageQuery = pageQuery.startAfter(requestCursor);
      const page = await pageQuery.get();
      requestDocs.push(...page.docs);
      if (page.docs.length < 500) break;
      requestCursor = page.docs[page.docs.length - 1];
    }
  }
  const absences = requestDocs.flatMap((doc) => {
    const item = doc.data();
    const employeeUid = String(item.employeeUid ?? "");
    const employee = employeeByUid.get(employeeUid);
    const startDate = String(item.startDate ?? "");
    const endDate = String(item.endDate ?? "");
    if (!employee || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(endDate) ||
        startDate > monthEnd || endDate < monthStart ||
        (item.status !== "pending" && item.status !== "approved")) return [];
    return [{
      id: doc.id, employeeUid, employeeName: employee.displayName, department: employee.department,
      startDate, endDate, workingDays: Number(item.workingDays ?? 0), status: item.status
    }];
  }).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.employeeName.localeCompare(b.employeeName, "pl"));
  return { month, monthStart, monthEnd, absences };
});

export const getAdminDirectory = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może zarządzać pracownikami.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 100 : Number(data.limit);
  const cursor = data.cursor;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit katalogu musi być liczbą całkowitą od 1 do 100.");
  }
  if (cursor !== undefined && (typeof cursor !== "string" || !cursor.trim() || cursor.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor katalogu pracowników.");
  }

  let employeeQuery = db.collection("employees")
    .where("companyId", "==", user.companyId)
    .orderBy(FieldPath.documentId(), "asc");
  if (typeof cursor === "string") {
    const cursorSnapshot = await db.collection("employees").doc(cursor).get();
    if (!cursorSnapshot.exists || cursorSnapshot.data()?.companyId !== user.companyId) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do katalogu tej firmy.");
    }
    employeeQuery = employeeQuery.startAfter(cursorSnapshot);
  }
  const [snapshot, managersSnapshot] = await Promise.all([
    employeeQuery.limit(pageSize + 1).get(),
    db.collection("employees")
      .where("companyId", "==", user.companyId)
      .where("role", "==", "manager")
      .where("active", "==", true)
      .get()
  ]);
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = snapshot.docs.slice(0, pageSize);

  // Fetch balances in one batched Admin SDK read for the current page.
  const balanceRefs = pageDocs.map((doc) => db.collection("leaveBalances").doc(doc.id));
  const balanceSnapshots = balanceRefs.length > 0 ? await db.getAll(...balanceRefs) : [];
  const employees = pageDocs.map((doc, index) => {
    const employee = doc.data();
    const balanceSnap = balanceSnapshots[index];
    const balance = balanceSnap.exists && balanceSnap.data()?.companyId === user.companyId
      ? balanceSnap.data()
      : undefined;
    return {
      uid: doc.id,
      displayName: employee.displayName ?? "",
      department: employee.department ?? "",
      managerUid: employee.managerUid ?? "",
      role: employee.role === "manager" ? "manager" : "employee",
      active: employee.active === true,
      availableDays: Number(balance?.availableDays ?? 0),
      usedDays: Number(balance?.usedDays ?? 0),
      annualLimit: Number(balance?.annualLimit ?? 0)
    };
  });
  const managers = managersSnapshot.docs.map((doc) => ({
    uid: doc.id,
    displayName: String(doc.data().displayName ?? ""),
    department: String(doc.data().department ?? "")
  })).sort((a, b) => a.displayName.localeCompare(b.displayName, "pl"));
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1]?.id ?? null : null;

  const auditSnapshot = await db.collection("auditLogs")
    .where("companyId", "==", user.companyId)
    .orderBy("createdAt", "desc")
    .limit(30)
    .get();
  const auditLogs = auditSnapshot.docs.map((doc) => {
    const item = doc.data();
    return {
      id: doc.id,
      actorUid: String(item.actorUid ?? ""),
      action: String(item.action ?? ""),
      targetId: String(item.targetId ?? ""),
      createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
        ? item.createdAt.toMillis()
        : null
    };
  }).sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0)).slice(0, 30);

  const [departmentSnapshot, holidaySnapshot] = await Promise.all([
    db.collection("departments").where("companyId", "==", user.companyId).get(),
    db.collection("holidays").where("companyId", "==", user.companyId).get()
  ]);
  const departments = departmentSnapshot.docs.map((doc) => ({
    id: doc.id,
    name: String(doc.data().name ?? ""),
    active: doc.data().active !== false
  })).sort((a, b) => a.name.localeCompare(b.name, "pl"));
  const holidays = holidaySnapshot.docs.map((doc) => ({
    id: doc.id,
    date: String(doc.data().date ?? ""),
    name: String(doc.data().name ?? "Święto firmowe")
  })).sort((a, b) => a.date.localeCompare(b.date));

  return { employees, managers, nextCursor, hasMore, auditLogs, departments, holidays };
});

export const saveEmployeeProfile = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może edytować profile pracowników.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const uid = typeof data.uid === "string" ? data.uid.trim() : "";
  const displayName = typeof data.displayName === "string" ? data.displayName.trim() : "";
  const department = typeof data.department === "string" ? data.department.trim() : "";
  const managerUid = typeof data.managerUid === "string" ? data.managerUid.trim() : "";
  const role = data.role;
  const annualLimit = Number(data.annualLimit);

  if (!uid || uid.length > 128 || uid === user.uid) {
    throw new HttpsError("invalid-argument", "Wybierz prawidłowe konto pracownika inne niż własne konto administratora.");
  }
  if (!displayName || displayName.length > 120) {
    throw new HttpsError("invalid-argument", "Imię i nazwisko jest wymagane (maksymalnie 120 znaków).");
  }
  if (department.length > 100) {
    throw new HttpsError("invalid-argument", "Nazwa działu może mieć maksymalnie 100 znaków.");
  }
  if (role !== "employee" && role !== "manager") {
    throw new HttpsError("invalid-argument", "Można przypisać wyłącznie rolę pracownika lub kierownika.");
  }
  if (role === "employee" && !managerUid) {
    throw new HttpsError("failed-precondition", "Każdy pracownik musi mieć przypisanego bezpośredniego kierownika.");
  }
  if (!Number.isInteger(annualLimit) || annualLimit < 0 || annualLimit > 60) {
    throw new HttpsError("invalid-argument", "Roczny limit musi być liczbą całkowitą od 0 do 60.");
  }

  return withEmployeeAdminLock(uid, async () => {
  const targetAuthUser = await auth.getUser(uid);
  if (targetAuthUser.disabled) {
    throw new HttpsError("failed-precondition", "Konto użytkownika jest wyłączone w Firebase Authentication.");
  }
  if (!targetAuthUser.emailVerified) {
    throw new HttpsError("failed-precondition", "Użytkownik musi najpierw potwierdzić adres e-mail.");
  }
  const oldClaims = targetAuthUser.customClaims ?? {};
  if (oldClaims.companyId && oldClaims.companyId !== user.companyId) {
    throw new HttpsError("permission-denied", "To konto jest już przypisane do innej firmy.");
  }
  if (oldClaims.role === "admin") {
    throw new HttpsError("permission-denied", "Nie można zmieniać kont administratorów z poziomu katalogu pracowników.");
  }

  if (managerUid) {
    if (managerUid === uid) {
      throw new HttpsError("invalid-argument", "Pracownik nie może być własnym kierownikiem.");
    }
    const managerAuth = await auth.getUser(managerUid);
    if (managerAuth.disabled || managerAuth.customClaims?.companyId !== user.companyId ||
        managerAuth.customClaims?.role !== "manager") {
      throw new HttpsError("failed-precondition", "Wybrany kierownik nie ma aktywnej roli kierownika w tej firmie.");
    }
    const managerSnap = await db.collection("employees").doc(managerUid).get();
    if (!managerSnap.exists || managerSnap.data()?.companyId !== user.companyId ||
        managerSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil wybranego kierownika nie jest aktywny w tej firmie.");
    }
  }

  const employeeRef = db.collection("employees").doc(uid);
  const balanceRef = db.collection("leaveBalances").doc(uid);
  const auditRef = db.collection("auditLogs").doc();
  const nextClaims = { ...oldClaims, companyId: user.companyId, role };

  await auth.setCustomUserClaims(uid, nextClaims);
  try {
    await db.runTransaction(async (transaction) => {
      const [employeeSnap, balanceSnap, reportsSnap, pendingRequestsSnap] = await Promise.all([
        transaction.get(employeeRef),
        transaction.get(balanceRef),
        transaction.get(db.collection("employees").where("companyId", "==", user.companyId)
          .where("managerUid", "==", uid).limit(1)),
        transaction.get(db.collection("leaveRequests")
          .where("companyId", "==", user.companyId)
          .where("employeeUid", "==", uid)
          .where("status", "==", "pending"))
      ]);

      if (employeeSnap.exists && employeeSnap.data()?.companyId !== user.companyId) {
        throw new HttpsError("permission-denied", "Profil należy do innej firmy.");
      }
      const previousManagerUid = String(employeeSnap.data()?.managerUid ?? "");
      const previousDepartment = String(employeeSnap.data()?.department ?? "");
      const departmentChanged = !employeeSnap.exists || previousDepartment !== department;
      const departmentLockRef = db.collection("companyLocks")
        .doc(`${encodeURIComponent(user.companyId)}_departments`);
      if (departmentChanged) {
        await transaction.get(departmentLockRef);
        if (department) {
          const departmentQuery = await transaction.get(db.collection("departments")
            .where("companyId", "==", user.companyId)
            .where("name", "==", department)
            .where("active", "==", true)
            .limit(1));
          if (departmentQuery.empty) {
            throw new HttpsError("failed-precondition", "Wybrany dział nie istnieje lub jest nieaktywny.");
          }
        }
      }
      if (employeeSnap.exists && previousManagerUid !== managerUid && !pendingRequestsSnap.empty) {
        throw new HttpsError("failed-precondition", "Nie można zmienić kierownika pracownika, który ma oczekujący wniosek urlopowy. Najpierw rozpatrz wniosek.");
      }
      if (role === "employee" && reportsSnap.size > 0) {
        throw new HttpsError("failed-precondition", "Nie można odebrać roli kierownika, dopóki przypisani pracownicy nie mają innego kierownika.");
      }

      // Read the manager profile inside this transaction. Assignment changes
      // also increment a revision on both affected manager documents, making
      // them conflict with a concurrent manager deactivation transaction.
      // This prevents a report from being assigned to a manager whose account
      // is being disabled at the same time.
      const assignmentChanged = !employeeSnap.exists || previousManagerUid !== managerUid;
      const managerUidsToLock = assignmentChanged
        ? [...new Set([previousManagerUid, role === "employee" ? managerUid : ""].filter((value) => value.length > 0))]
        : [];
      const managerSnapshots = await Promise.all(managerUidsToLock.map((managerId) =>
        transaction.get(db.collection("employees").doc(managerId))
      ));
      const managerByUid = new Map(managerSnapshots.map((snapshot) => [snapshot.id, snapshot]));
      if (role === "employee") {
        const newManager = managerByUid.get(managerUid) ??
          await transaction.get(db.collection("employees").doc(managerUid));
        if (!newManager.exists || newManager.data()?.companyId !== user.companyId ||
            newManager.data()?.active !== true || newManager.data()?.role !== "manager") {
          throw new HttpsError("failed-precondition", "Wybrany kierownik nie jest aktywny w tej firmie.");
        }
      }
      if (assignmentChanged) {
        for (const managerSnapshot of managerSnapshots) {
          if (managerSnapshot.exists && managerSnapshot.data()?.companyId === user.companyId &&
              managerSnapshot.data()?.role === "manager") {
            transaction.update(managerSnapshot.ref, {
              teamAssignmentRevision: FieldValue.increment(1),
              updatedAt: FieldValue.serverTimestamp()
            });
          }
        }
      }

      const previousUsedDays = balanceSnap.exists &&
        balanceSnap.data()?.companyId === user.companyId
        ? Number(balanceSnap.data()?.usedDays ?? 0)
        : 0;
      if (!Number.isFinite(previousUsedDays) || previousUsedDays < 0 || previousUsedDays > annualLimit) {
        throw new HttpsError("failed-precondition", "Nowy limit jest niższy niż liczba wykorzystanych dni urlopu.");
      }
      const pendingDays = pendingRequestsSnap.docs.reduce((total, doc) => {
        const days = Number(doc.data().workingDays);
        if (!Number.isInteger(days) || days <= 0) {
          throw new HttpsError("data-loss", "Oczekujący wniosek zawiera nieprawidłową liczbę dni.");
        }
        return total + days;
      }, 0);
      if (annualLimit < previousUsedDays + pendingDays) {
        throw new HttpsError(
          "failed-precondition",
          "Nowy limit musi pokrywać wykorzystane dni urlopu oraz dni we wszystkich oczekujących wnioskach."
        );
      }

      if (departmentChanged) {
        transaction.set(departmentLockRef, {
          revision: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
      }

      transaction.set(employeeRef, {
        companyId: user.companyId,
        displayName,
        department,
        managerUid,
        role,
        active: true,
        updatedAt: FieldValue.serverTimestamp(),
        ...(employeeSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
      }, { merge: true });

      transaction.set(balanceRef, {
        companyId: user.companyId,
        annualLimit,
        usedDays: previousUsedDays,
        availableDays: annualLimit - previousUsedDays,
        updatedAt: FieldValue.serverTimestamp(),
        ...(balanceSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
      }, { merge: true });

      transaction.create(auditRef, {
        companyId: user.companyId,
        actorUid: user.uid,
        action: "employee_profile_saved",
        targetId: uid,
        createdAt: FieldValue.serverTimestamp()
      });
    });
  } catch (error) {
    await auth.setCustomUserClaims(uid, oldClaims);
    throw error;
  }

  return { uid, role, status: "saved" };
  });
});



export const saveDepartment = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać działami.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!name || name.length > 80) throw new HttpsError("invalid-argument", "Nazwa działu jest wymagana (maksymalnie 80 znaków).");

  const departmentRef = id ? db.collection("departments").doc(id) : db.collection("departments").doc();
  const departmentLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_departments`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(departmentLockRef);
    const [departments, current] = await Promise.all([
      transaction.get(db.collection("departments").where("companyId", "==", user.companyId)),
      id ? transaction.get(departmentRef) : Promise.resolve(null)
    ]);
    if (id && (!current?.exists || current.data()?.companyId !== user.companyId)) {
      throw new HttpsError("not-found", "Nie znaleziono działu w tej firmie.");
    }
    const duplicate = departments.docs.find((doc) =>
      doc.id !== id && String(doc.data().name ?? "").toLocaleLowerCase("pl") === name.toLocaleLowerCase("pl")
    );
    if (duplicate) throw new HttpsError("already-exists", "Dział o takiej nazwie już istnieje.");

    if (current?.exists) {
      const previousName = String(current.data()?.name ?? "");
      if (previousName !== name) {
        const assignedEmployees = await transaction.get(db.collection("employees")
          .where("companyId", "==", user.companyId)
          .where("department", "==", previousName)
          .limit(1));
        if (!assignedEmployees.empty) {
          throw new HttpsError("failed-precondition", "Nie można zmienić nazwy działu przypisanego do pracowników. Najpierw zmień dział w ich profilach.");
        }
      }
    }
    transaction.set(departmentLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.set(departmentRef, {
      companyId: user.companyId, name, active: true,
      updatedAt: FieldValue.serverTimestamp(),
      ...(id ? {} : { createdAt: FieldValue.serverTimestamp() })
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "department_saved",
      targetId: departmentRef.id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id: departmentRef.id, name, status: "saved" };
});

export const deleteDepartment = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać działami.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!id) throw new HttpsError("invalid-argument", "Nieprawidłowy identyfikator działu.");
  const ref = db.collection("departments").doc(id);
  const departmentLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_departments`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(departmentLockRef);
    const snap = await transaction.get(ref);
    if (!snap.exists || snap.data()?.companyId !== user.companyId) {
      throw new HttpsError("not-found", "Nie znaleziono działu.");
    }
    const name = String(snap.data()?.name ?? "");
    const employees = await transaction.get(db.collection("employees")
      .where("companyId", "==", user.companyId)
      .where("department", "==", name)
      .limit(1));
    if (!employees.empty) {
      throw new HttpsError("failed-precondition", "Nie można usunąć działu przypisanego do pracowników. Najpierw zmień ich dział.");
    }
    transaction.delete(ref);
    transaction.set(departmentLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "department_deleted",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, status: "deleted" };
});

export const saveCompanyHoliday = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać świętami firmowymi.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const date = typeof data.date === "string" ? data.date.trim() : "";
  const name = typeof data.name === "string" ? data.name.trim() : "";
  parseDateOnly(date, "date");
  if (!name || name.length > 100) throw new HttpsError("invalid-argument", "Nazwa święta jest wymagana (maksymalnie 100 znaków).");
  const id = `${encodeURIComponent(user.companyId)}_${date}`;
  const ref = db.collection("holidays").doc(id);
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(holidayLockRef);
    const existing = await transaction.get(ref);
    if (existing.exists && existing.data()?.companyId !== user.companyId) {
      throw new HttpsError("already-exists", "Nie można użyć identyfikatora święta należącego do innej firmy.");
    }
    transaction.set(holidayLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.set(ref, {
      companyId: user.companyId, date, name,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "company_holiday_saved",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, date, name, status: "saved" };
});

export const deleteCompanyHoliday = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać świętami firmowymi.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!id) throw new HttpsError("invalid-argument", "Nieprawidłowy identyfikator święta.");
  const ref = db.collection("holidays").doc(id);
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(holidayLockRef);
    const snap = await transaction.get(ref);
    if (!snap.exists || snap.data()?.companyId !== user.companyId) {
      throw new HttpsError("not-found", "Nie znaleziono święta firmowego.");
    }
    transaction.delete(ref);
    transaction.set(holidayLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "company_holiday_deleted",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, status: "deleted" };
});

export const setEmployeeActive = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może aktywować lub dezaktywować konta.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const uid = typeof data.uid === "string" ? data.uid.trim() : "";
  const active = data.active;
  if (!uid || uid.length > 128 || uid === user.uid || typeof active !== "boolean") {
    throw new HttpsError("invalid-argument", "Wskaż konto pracownika i prawidłowy stan aktywności.");
  }

import { countWorkingDays, dateKey, overlaps } from "./leaveDomain";
import { canReceiveNotification } from "./notificationEligibility";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getMessaging } from "firebase-admin/messaging";
import { createHash, randomUUID } from "node:crypto";
import { FieldPath, FieldValue, getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
setGlobalOptions({ region: "europe-west1", maxInstances: 10 });

const db = getFirestore();
const auth = getAuth();

async function withEmployeeAdminLock<T>(uid: string, operation: () => Promise<T>): Promise<T> {
  const lockRef = db.collection("employeeAdminLocks").doc(encodeURIComponent(uid));
  const lockToken = randomUUID();
  const now = Date.now();

  // Auth and Firestore cannot participate in one atomic transaction. Serialize
  // all administrator mutations for one employee while the two systems are reconciled.
  // Callable functions have a bounded execution time; the lease also permits recovery
  // if an invocation is terminated before its finally block can release the lock.
  await db.runTransaction(async (transaction) => {
    const lockSnapshot = await transaction.get(lockRef);
    const lockedAtMs = Number(lockSnapshot.data()?.lockedAtMs ?? 0);
    if (lockSnapshot.exists && now - lockedAtMs < 120_000) {
      throw new HttpsError(
        "aborted",
        "To konto jest właśnie modyfikowane przez innego administratora. Spróbuj ponownie za chwilę."
      );
    }
    transaction.set(lockRef, { token: lockToken, lockedAtMs: now });
  });

  try {
    return await operation();
  } finally {
    await db.runTransaction(async (transaction) => {
      const lockSnapshot = await transaction.get(lockRef);
      if (lockSnapshot.data()?.token === lockToken) {
        transaction.delete(lockRef);
      }
    });
  }
}

function fcmTokenId(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function notifyUser(
  uid: string,
  title: string,
  body: string,
  data: Record<string, string>
): Promise<void> {
  // The Firebase Emulator Suite has no FCM emulator. Keep integration tests offline.
  if (process.env.FUNCTIONS_EMULATOR === "true") return;
  try {
    // Device tokens can outlive an account's active session. Re-check the recipient's
    // live Auth state and employee profile before sending any notification.
    const recipient = await auth.getUser(uid);
    const recipientClaims = recipient.customClaims ?? {};
    const recipientProfile = await db.collection("employees").doc(uid).get();
    const profile = recipientProfile.data();
    if (!canReceiveNotification({
      disabled: recipient.disabled,
      emailVerified: recipient.emailVerified,
      role: recipientClaims.role,
      companyId: recipientClaims.companyId,
      profileExists: recipientProfile.exists,
      profileActive: profile?.active,
      profileRole: profile?.role,
      profileCompanyId: profile?.companyId
    })) return;

    const snapshot = await db.collection("userDevices").doc(uid).collection("tokens").get();
    const entries = snapshot.docs
      .map((doc) => ({ ref: doc.ref, token: String(doc.data().token ?? "") }))
      .filter((entry) => entry.token.length > 0);

    for (let offset = 0; offset < entries.length; offset += 500) {
      const chunk = entries.slice(offset, offset + 500);
      const result = await getMessaging().sendEachForMulticast({
        tokens: chunk.map((entry) => entry.token),
        notification: { title, body },
        data
      });
      const cleanup = db.batch();
      let hasInvalidTokens = false;
      result.responses.forEach((response, index) => {
        if (!response.success &&
            ["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(response.error?.code ?? "")) {
          cleanup.delete(chunk[index].ref);
          hasInvalidTokens = true;
        }
      });
      if (hasInvalidTokens) await cleanup.commit();
    }
  } catch (error) {
    // A push failure must never roll back a leave request or its balance transaction.
    console.warn("Nie udało się wysłać powiadomienia push.", error);
  }
}

export const registerFcmToken = onCall(async (request) => {
  const user = await requireUser(request);
  const token = typeof (request.data as Record<string, unknown> | undefined)?.token === "string"
    ? String((request.data as Record<string, unknown>).token).trim()
    : "";
  if (token.length < 20 || token.length > 4096) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy token urządzenia.");
  }
  await db.collection("userDevices").doc(user.uid).collection("tokens").doc(fcmTokenId(token)).set({
    token,
    updatedAt: FieldValue.serverTimestamp()
  }, { merge: true });
  return { status: "registered" };
});

export const unregisterFcmToken = onCall(async (request) => {
  const user = await requireUser(request);
  const token = typeof (request.data as Record<string, unknown> | undefined)?.token === "string"
    ? String((request.data as Record<string, unknown>).token).trim()
    : "";
  if (token.length < 20 || token.length > 4096) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy token urządzenia.");
  }
  await db.collection("userDevices").doc(user.uid).collection("tokens").doc(fcmTokenId(token)).delete();
  return { status: "unregistered" };
});

type UserContext = {
  uid: string;
  companyId: string;
  role: string;
};

async function requireUser(request: CallableRequest<unknown>): Promise<UserContext> {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Zaloguj się, aby wykonać tę operację.");
  }
  if (request.auth.token.email_verified !== true) {
    throw new HttpsError("failed-precondition", "Potwierdź adres e-mail przed korzystaniem z aplikacji.");
  }

  const companyId = String(request.auth.token.companyId ?? "");
  const role = String(request.auth.token.role ?? "");
  if (!companyId || !["employee", "manager", "admin"].includes(role)) {
    throw new HttpsError("permission-denied", "Konto nie ma przypisanej firmy lub roli.");
  }

  // ID tokens can remain valid after an account is disabled or its claims change.
  // Check live Auth state and the employee profile before every callable operation.
  const authUser = await auth.getUser(request.auth.uid);
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "Konto zostało dezaktywowane przez administratora.");
  }
  const liveClaims = authUser.customClaims ?? {};
  if (String(liveClaims.companyId ?? "") !== companyId ||
      String(liveClaims.role ?? "") !== role) {
    throw new HttpsError("permission-denied", "Uprawnienia konta uległy zmianie. Zaloguj się ponownie.");
  }
  if (role !== "admin") {
    const employee = await db.collection("employees").doc(request.auth.uid).get();
    if (!employee.exists || employee.data()?.companyId !== companyId ||
        employee.data()?.active !== true || employee.data()?.role !== role) {
      throw new HttpsError("permission-denied", "Konto pracownika jest nieaktywne lub dane profilu nie zgadzają się z uprawnieniami logowania.");
    }
  }

  return { uid: request.auth.uid, companyId, role };
}

function parseDateOnly(value: unknown, fieldName: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpsError("invalid-argument", `Pole ${fieldName} musi mieć format RRRR-MM-DD.`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new HttpsError("invalid-argument", `Nieprawidłowa data w polu ${fieldName}.`);
  }
  return parsed;
}



function warsawToday(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export const submitLeaveRequest = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "employee" && user.role !== "manager") {
    throw new HttpsError("permission-denied", "Wniosek może złożyć konto pracownika.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const start = parseDateOnly(data.startDate, "startDate");
  const end = parseDateOnly(data.endDate, "endDate");
  const startDate = dateKey(start);
  const endDate = dateKey(end);

  if (endDate < startDate) {
    throw new HttpsError("invalid-argument", "Data końcowa nie może być wcześniejsza niż początkowa.");
  }
  if (startDate < warsawToday()) {
    throw new HttpsError("invalid-argument", "Nie można składać wniosku z datą z przeszłości.");
  }
  if ((end.getTime() - start.getTime()) / 86_400_000 > 366) {
    throw new HttpsError("invalid-argument", "Zakres wniosku nie może przekraczać 367 dni.");
  }

  const note = typeof data.note === "string" ? data.note.trim() : "";
  if (note.length > 500) {
    throw new HttpsError("invalid-argument", "Uwagi mogą mieć maksymalnie 500 znaków.");
  }

  const employeeRef = db.collection("employees").doc(user.uid);
  const balanceRef = db.collection("leaveBalances").doc(user.uid);
  const requestsQuery = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("employeeUid", "==", user.uid);
  const holidaysQuery = db.collection("holidays").where("companyId", "==", user.companyId);
  // A company-scoped revision fence makes a concurrent holiday edit invalidate
  // this transaction's day-count snapshot without serializing all employees.
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const newRequestRef = db.collection("leaveRequests").doc();
  const auditRef = db.collection("auditLogs").doc();

  const result = await db.runTransaction(async (transaction) => {
    const [employeeSnap, balanceSnap, requestsSnap, holidaysSnap, holidayLockSnap] = await Promise.all([
      transaction.get(employeeRef),
      transaction.get(balanceRef),
      transaction.get(requestsQuery),
      transaction.get(holidaysQuery),
      transaction.get(holidayLockRef)
    ]);
    // Reading the revision fence in this transaction is essential: a holiday
    // edit increments this document and forces a retry with a fresh holiday set.
    void holidayLockSnap;

    if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId || employeeSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil pracownika jest nieaktywny lub nieprawidłowy.");
    }
    const employee = employeeSnap.data()!;
    const managerUid = String(employee.managerUid ?? "");
    if (user.role === "employee" && !managerUid) {
      throw new HttpsError("failed-precondition", "Pracownik nie ma przypisanego kierownika.");
    }
    // A manager without a superior may submit a request for admin approval.
    if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
      throw new HttpsError("failed-precondition", "Nie znaleziono salda urlopowego pracownika.");
    }

    const existing = requestsSnap.docs
      .map((doc) => doc.data())
      .filter((item) => item.status === "pending" || item.status === "approved");

    if (existing.some((item) =>
      typeof item.startDate === "string" &&
      typeof item.endDate === "string" &&
      overlaps(startDate, endDate, item.startDate, item.endDate)
    )) {
      throw new HttpsError("already-exists", "Termin nakłada się na inny aktywny wniosek.");
    }

    const companyHolidays = new Set<string>();
    for (const holidayDoc of holidaysSnap.docs) {
      const holiday = holidayDoc.data();
      if (typeof holiday.date === "string") companyHolidays.add(holiday.date);
    }

    const workingDays = countWorkingDays(start, end, companyHolidays);
    if (workingDays <= 0) {
      throw new HttpsError("invalid-argument", "Wybrany zakres nie zawiera dni roboczych.");
    }

    const balance = balanceSnap.data()!;
    const availableDays = Number(balance.availableDays);
    if (!Number.isInteger(availableDays) || availableDays < 0) {
      throw new HttpsError("data-loss", "Saldo pracownika zawiera nieprawidłową liczbę dostępnych dni.");
    }
    const pendingRequests = existing.filter((item) => item.status === "pending");
    const pendingValues = pendingRequests.map((item) => Number(item.workingDays));
    if (pendingValues.some((days) => !Number.isInteger(days) || days <= 0)) {
      throw new HttpsError("data-loss", "Istniejący wniosek oczekujący zawiera nieprawidłową liczbę dni.");
    }
    const pendingDays = pendingValues.reduce((sum, days) => sum + days, 0);
    if (workingDays > availableDays - pendingDays) {
      throw new HttpsError("failed-precondition", "Brak wystarczającego dostępnego limitu urlopu.");
    }

    // Serialize submissions for this employee. Firestore transactions do not
    // provide a predicate lock for an empty query result, so two simultaneous
    // overlapping submissions could otherwise both pass the overlap check.
    // Updating the employee document makes concurrent submissions conflict;
    // the retried transaction then observes the request created by the winner.
    transaction.update(employeeRef, {
      leaveRequestRevision: FieldValue.increment(1)
    });

    transaction.create(newRequestRef, {
      companyId: user.companyId,
      employeeUid: user.uid,
      managerUid,
      startDate,
      endDate,
      workingDays,
      note,
      status: "pending",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.create(auditRef, {
      companyId: user.companyId,
      actorUid: user.uid,
      action: "leave_request_submitted",
      targetId: newRequestRef.id,
      createdAt: FieldValue.serverTimestamp()
    });

    return { requestId: newRequestRef.id, workingDays, managerUid };
  });

  if (result.managerUid) {
    await notifyUser(result.managerUid, "Nowy wniosek urlopowy", "Otrzymałeś nowy wniosek do rozpatrzenia.", {
      type: "leave_request_submitted", requestId: result.requestId
    });
  }
  return { requestId: result.requestId, workingDays: result.workingDays, status: "pending" };
});

export const getMyLeaveData = onCall(async (request) => {
  const user = await requireUser(request);
  const employeeRef = db.collection("employees").doc(user.uid);
  const balanceRef = db.collection("leaveBalances").doc(user.uid);
  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }
  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let requestsQuery = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("employeeUid", "==", user.uid)
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        cursorData?.employeeUid !== user.uid) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do historii tego pracownika.");
    }
    requestsQuery = requestsQuery.startAfter(cursorSnapshot);
  }
  const [employeeSnap, balanceSnap, requestsSnap] = await Promise.all([
    employeeRef.get(),
    balanceRef.get(),
    requestsQuery.limit(pageSize + 1).get()
  ]);

  if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId ||
      employeeSnap.data()?.active !== true) {
    throw new HttpsError("failed-precondition", "Konto oczekuje na aktywację przez administratora firmy.");
  }
  if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
    throw new HttpsError("failed-precondition", "Administrator nie skonfigurował jeszcze salda urlopowego.");
  }

  const employee = employeeSnap.data()!;
  const balance = balanceSnap.data()!;
  const hasMore = requestsSnap.docs.length > pageSize;
  const pageDocs = requestsSnap.docs.slice(0, pageSize);
  const requests = pageDocs.map((doc) => {
    const item = doc.data();
    const createdAt = item.createdAt && typeof item.createdAt.toMillis === "function"
      ? item.createdAt.toMillis()
      : null;
    return {
      id: doc.id,
      startDate: item.startDate,
      endDate: item.endDate,
      workingDays: item.workingDays,
      note: item.note ?? "",
      status: item.status,
      createdAt
    };
  });

  return {
    email: request.auth?.token.email ?? "",
    role: user.role,
    employee: {
      displayName: employee.displayName ?? "",
      department: employee.department ?? "",
      managerUid: employee.managerUid ?? ""
    },
    balance: {
      availableDays: Number(balance.availableDays ?? 0),
      usedDays: Number(balance.usedDays ?? 0),
      annualLimit: Number(balance.annualLimit ?? 0)
    },
    requests,
    nextCursor: hasMore ? pageDocs[pageDocs.length - 1].id : null,
    hasMore
  };
});

export const getPendingLeaveRequests = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Lista oczekujących wniosków jest dostępna dla kierownika lub administratora.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }
  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let query = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("status", "==", "pending");
  if (user.role === "manager") {
    query = query.where("managerUid", "==", user.uid);
  }

  let orderedQuery = query
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        cursorData?.status !== "pending" ||
        (user.role === "manager" && cursorData?.managerUid !== user.uid)) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do oczekujących wniosków tego zakresu.");
    }
    orderedQuery = orderedQuery.startAfter(cursorSnapshot);
  }

  const snapshot = await orderedQuery.limit(pageSize + 1).get();
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = snapshot.docs.slice(0, pageSize);
  const employeeUids = [...new Set(pageDocs
    .map((doc) => String(doc.data().employeeUid ?? ""))
    .filter((uid) => uid.length > 0))];
  const employeeRefs = employeeUids.map((uid) => db.collection("employees").doc(uid));
  const employeeSnapshots = employeeRefs.length > 0 ? await db.getAll(...employeeRefs) : [];
  const employeeByUid = new Map(employeeSnapshots.map((employeeSnap) => [
    employeeSnap.id,
    employeeSnap.exists && employeeSnap.data()?.companyId === user.companyId
      ? employeeSnap.data()
      : undefined
  ]));

  const requests = pageDocs.flatMap((doc) => {
    const item = doc.data();
    const employeeUid = String(item.employeeUid ?? "");
    const employee = employeeByUid.get(employeeUid);
    // Keep manager authorization tied to the employee's current assignment,
    // not only the managerUid copied into the leave request.
    if (user.role === "manager" && employee?.managerUid !== user.uid) return [];

    return [{
      id: doc.id,
      employeeUid,
      employeeName: employee?.displayName ?? "Pracownik",
      department: employee?.department ?? "",
      startDate: item.startDate ?? "",
      endDate: item.endDate ?? "",
      workingDays: Number(item.workingDays ?? 0),
      note: item.note ?? "",
      createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
        ? item.createdAt.toMillis()
        : null
    }];
  });
  return {
    requests,
    nextCursor: hasMore ? pageDocs[pageDocs.length - 1].id : null,
    hasMore
  };
});

export const getManagerLeaveRequests = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Lista wniosków jest dostępna dla kierownika lub administratora.");
  }
  const data = (request.data ?? {}) as Record<string, unknown>;
  const requestedStatus = data.status ?? "all";
  const allowedStatuses = ["all", "pending", "approved", "rejected"];
  if (typeof requestedStatus !== "string" || !allowedStatuses.includes(requestedStatus)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy filtr statusu.");
  }
  const pageSize = data.limit === undefined ? 50 : Number(data.limit);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit strony musi być liczbą całkowitą od 1 do 100.");
  }

  // Manager visibility follows the employee's current assignment. Historical
  // requests retain their original managerUid for audit purposes, so filtering
  // the query by that snapshot would hide them from a newly assigned manager.
  let query = db.collection("leaveRequests").where("companyId", "==", user.companyId);
  if (requestedStatus !== "all") query = query.where("status", "==", requestedStatus);

  const cursorId = data.cursor;
  if (cursorId !== undefined && cursorId !== null &&
      (typeof cursorId !== "string" || !cursorId || cursorId.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor stronicowania.");
  }

  let orderedQuery = query
    .orderBy("createdAt", "desc")
    .orderBy(FieldPath.documentId(), "desc");
  let scanCursor: FirebaseFirestore.DocumentSnapshot | undefined;
  if (typeof cursorId === "string") {
    const cursorSnapshot = await db.collection("leaveRequests").doc(cursorId).get();
    const cursorData = cursorSnapshot.data();
    if (!cursorSnapshot.exists || cursorData?.companyId !== user.companyId ||
        (requestedStatus !== "all" && cursorData?.status !== requestedStatus)) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do wybranego zakresu wniosków.");
    }
    scanCursor = cursorSnapshot;
  }

  // Filter by the live employee assignment while scanning, rather than after
  // taking a single raw page. Otherwise reassigned employees' old requests can
  // fill a page and make the manager see an empty page despite older visible
  // requests. The cursor advances only through documents actually scanned.
  const requests: Array<{
    id: string;
    employeeUid: string;
    employeeName: string;
    department: string;
    startDate: string;
    endDate: string;
    workingDays: number;
    note: string;
    status: string;
    createdAt: number | null;
  }> = [];
  let hasMore = false;
  let nextCursor: string | null = null;
  let exhausted = false;

  while (!exhausted && !hasMore) {
    let pageQuery = orderedQuery.limit(100);
    if (scanCursor) pageQuery = pageQuery.startAfter(scanCursor);
    const page = await pageQuery.get();
    if (page.empty) break;

    const employeeUids = [...new Set(page.docs
      .map((doc) => String(doc.data().employeeUid ?? ""))
      .filter((uid) => uid.length > 0))];
    const employeeRefs = employeeUids.map((uid) => db.collection("employees").doc(uid));
    const employeeSnapshots = employeeRefs.length > 0 ? await db.getAll(...employeeRefs) : [];
    const employeeByUid = new Map(employeeSnapshots.map((employeeSnap) => [
      employeeSnap.id,
      employeeSnap.exists && employeeSnap.data()?.companyId === user.companyId
        ? employeeSnap.data()
        : undefined
    ]));

    for (const doc of page.docs) {
      const item = doc.data();
      const employeeUid = String(item.employeeUid ?? "");
      const employee = employeeByUid.get(employeeUid);
      if (user.role === "manager" && employee?.managerUid !== user.uid) {
        scanCursor = doc;
        continue;
      }

      if (requests.length === pageSize) {
        hasMore = true;
        nextCursor = scanCursor?.id ?? null;
        break;
      }

      requests.push({
        id: doc.id,
        employeeUid,
        employeeName: employee?.displayName ?? "Pracownik",
        department: employee?.department ?? "",
        startDate: String(item.startDate ?? ""),
        endDate: String(item.endDate ?? ""),
        workingDays: Number(item.workingDays ?? 0),
        note: String(item.note ?? ""),
        status: String(item.status ?? "pending"),
        createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
          ? item.createdAt.toMillis()
          : null
      });
      scanCursor = doc;
    }

    if (!hasMore) {
      exhausted = page.docs.length < 100;
      if (!exhausted) scanCursor = page.docs[page.docs.length - 1];
    }
  }

  return { requests, nextCursor, hasMore };
});

export const getTeamLeaveCalendar = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Kalendarz nieobecności jest dostępny dla kierownika lub administratora.");
  }
  const month = (request.data as Record<string, unknown> | undefined)?.month;
  if (typeof month !== "string" || !/^\d{4}-\d{2}$/.test(month)) {
    throw new HttpsError("invalid-argument", "Miesiąc musi mieć format RRRR-MM.");
  }
  const parsedStart = parseDateOnly(`${month}-01`, "month");
  const nextMonth = new Date(Date.UTC(parsedStart.getUTCFullYear(), parsedStart.getUTCMonth() + 1, 1));
  const monthStart = dateKey(parsedStart);
  const monthEnd = dateKey(new Date(nextMonth.getTime() - 86_400_000));
  let employeesQuery = db.collection("employees")
    .where("companyId", "==", user.companyId)
    .where("active", "==", true);
  if (user.role === "manager") employeesQuery = employeesQuery.where("managerUid", "==", user.uid);
  // Page through the full active team; a fixed limit silently omitted larger teams.
  const employeeByUid = new Map<string, { displayName: string; department: string }>();
  let employeeCursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  while (true) {
    let pageQuery = employeesQuery.orderBy(FieldPath.documentId()).limit(300);
    if (employeeCursor) pageQuery = pageQuery.startAfter(employeeCursor);
    const page = await pageQuery.get();
    for (const doc of page.docs) {
      employeeByUid.set(doc.id, {
        displayName: String(doc.data().displayName ?? "Pracownik"),
        department: String(doc.data().department ?? "")
      });
    }
    if (page.docs.length < 300) break;
    employeeCursor = page.docs[page.docs.length - 1];
  }

  const employeeUids = [...employeeByUid.keys()];
  const requestDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];
  for (let offset = 0; offset < employeeUids.length; offset += 30) {
    const chunk = employeeUids.slice(offset, offset + 30);
    let requestCursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    while (true) {
      let pageQuery = db.collection("leaveRequests")
        .where("companyId", "==", user.companyId)
        .where("employeeUid", "in", chunk)
        .orderBy(FieldPath.documentId())
        .limit(500);
      if (requestCursor) pageQuery = pageQuery.startAfter(requestCursor);
      const page = await pageQuery.get();
      requestDocs.push(...page.docs);
      if (page.docs.length < 500) break;
      requestCursor = page.docs[page.docs.length - 1];
    }
  }
  const absences = requestDocs.flatMap((doc) => {
    const item = doc.data();
    const employeeUid = String(item.employeeUid ?? "");
    const employee = employeeByUid.get(employeeUid);
    const startDate = String(item.startDate ?? "");
    const endDate = String(item.endDate ?? "");
    if (!employee || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(endDate) ||
        startDate > monthEnd || endDate < monthStart ||
        (item.status !== "pending" && item.status !== "approved")) return [];
    return [{
      id: doc.id, employeeUid, employeeName: employee.displayName, department: employee.department,
      startDate, endDate, workingDays: Number(item.workingDays ?? 0), status: item.status
    }];
  }).sort((a, b) => a.startDate.localeCompare(b.startDate) || a.employeeName.localeCompare(b.employeeName, "pl"));
  return { month, monthStart, monthEnd, absences };
});

export const getAdminDirectory = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może zarządzać pracownikami.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const pageSize = data.limit === undefined ? 100 : Number(data.limit);
  const cursor = data.cursor;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new HttpsError("invalid-argument", "Limit katalogu musi być liczbą całkowitą od 1 do 100.");
  }
  if (cursor !== undefined && (typeof cursor !== "string" || !cursor.trim() || cursor.length > 1500)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy kursor katalogu pracowników.");
  }

  let employeeQuery = db.collection("employees")
    .where("companyId", "==", user.companyId)
    .orderBy(FieldPath.documentId(), "asc");
  if (typeof cursor === "string") {
    const cursorSnapshot = await db.collection("employees").doc(cursor).get();
    if (!cursorSnapshot.exists || cursorSnapshot.data()?.companyId !== user.companyId) {
      throw new HttpsError("invalid-argument", "Kursor nie należy do katalogu tej firmy.");
    }
    employeeQuery = employeeQuery.startAfter(cursorSnapshot);
  }
  const [snapshot, managersSnapshot] = await Promise.all([
    employeeQuery.limit(pageSize + 1).get(),
    db.collection("employees")
      .where("companyId", "==", user.companyId)
      .where("role", "==", "manager")
      .where("active", "==", true)
      .get()
  ]);
  const hasMore = snapshot.docs.length > pageSize;
  const pageDocs = snapshot.docs.slice(0, pageSize);

  // Fetch balances in one batched Admin SDK read for the current page.
  const balanceRefs = pageDocs.map((doc) => db.collection("leaveBalances").doc(doc.id));
  const balanceSnapshots = balanceRefs.length > 0 ? await db.getAll(...balanceRefs) : [];
  const employees = pageDocs.map((doc, index) => {
    const employee = doc.data();
    const balanceSnap = balanceSnapshots[index];
    const balance = balanceSnap.exists && balanceSnap.data()?.companyId === user.companyId
      ? balanceSnap.data()
      : undefined;
    return {
      uid: doc.id,
      displayName: employee.displayName ?? "",
      department: employee.department ?? "",
      managerUid: employee.managerUid ?? "",
      role: employee.role === "manager" ? "manager" : "employee",
      active: employee.active === true,
      availableDays: Number(balance?.availableDays ?? 0),
      usedDays: Number(balance?.usedDays ?? 0),
      annualLimit: Number(balance?.annualLimit ?? 0)
    };
  });
  const managers = managersSnapshot.docs.map((doc) => ({
    uid: doc.id,
    displayName: String(doc.data().displayName ?? ""),
    department: String(doc.data().department ?? "")
  })).sort((a, b) => a.displayName.localeCompare(b.displayName, "pl"));
  const nextCursor = hasMore ? pageDocs[pageDocs.length - 1]?.id ?? null : null;

  const auditSnapshot = await db.collection("auditLogs")
    .where("companyId", "==", user.companyId)
    .orderBy("createdAt", "desc")
    .limit(30)
    .get();
  const auditLogs = auditSnapshot.docs.map((doc) => {
    const item = doc.data();
    return {
      id: doc.id,
      actorUid: String(item.actorUid ?? ""),
      action: String(item.action ?? ""),
      targetId: String(item.targetId ?? ""),
      createdAt: item.createdAt && typeof item.createdAt.toMillis === "function"
        ? item.createdAt.toMillis()
        : null
    };
  }).sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0)).slice(0, 30);

  const [departmentSnapshot, holidaySnapshot] = await Promise.all([
    db.collection("departments").where("companyId", "==", user.companyId).get(),
    db.collection("holidays").where("companyId", "==", user.companyId).get()
  ]);
  const departments = departmentSnapshot.docs.map((doc) => ({
    id: doc.id,
    name: String(doc.data().name ?? ""),
    active: doc.data().active !== false
  })).sort((a, b) => a.name.localeCompare(b.name, "pl"));
  const holidays = holidaySnapshot.docs.map((doc) => ({
    id: doc.id,
    date: String(doc.data().date ?? ""),
    name: String(doc.data().name ?? "Święto firmowe")
  })).sort((a, b) => a.date.localeCompare(b.date));

  return { employees, managers, nextCursor, hasMore, auditLogs, departments, holidays };
});

export const saveEmployeeProfile = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może edytować profile pracowników.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const uid = typeof data.uid === "string" ? data.uid.trim() : "";
  const displayName = typeof data.displayName === "string" ? data.displayName.trim() : "";
  const department = typeof data.department === "string" ? data.department.trim() : "";
  const managerUid = typeof data.managerUid === "string" ? data.managerUid.trim() : "";
  const role = data.role;
  const annualLimit = Number(data.annualLimit);

  if (!uid || uid.length > 128 || uid === user.uid) {
    throw new HttpsError("invalid-argument", "Wybierz prawidłowe konto pracownika inne niż własne konto administratora.");
  }
  if (!displayName || displayName.length > 120) {
    throw new HttpsError("invalid-argument", "Imię i nazwisko jest wymagane (maksymalnie 120 znaków).");
  }
  if (department.length > 100) {
    throw new HttpsError("invalid-argument", "Nazwa działu może mieć maksymalnie 100 znaków.");
  }
  if (role !== "employee" && role !== "manager") {
    throw new HttpsError("invalid-argument", "Można przypisać wyłącznie rolę pracownika lub kierownika.");
  }
  if (role === "employee" && !managerUid) {
    throw new HttpsError("failed-precondition", "Każdy pracownik musi mieć przypisanego bezpośredniego kierownika.");
  }
  if (!Number.isInteger(annualLimit) || annualLimit < 0 || annualLimit > 60) {
    throw new HttpsError("invalid-argument", "Roczny limit musi być liczbą całkowitą od 0 do 60.");
  }

  return withEmployeeAdminLock(uid, async () => {
  const targetAuthUser = await auth.getUser(uid);
  if (targetAuthUser.disabled) {
    throw new HttpsError("failed-precondition", "Konto użytkownika jest wyłączone w Firebase Authentication.");
  }
  if (!targetAuthUser.emailVerified) {
    throw new HttpsError("failed-precondition", "Użytkownik musi najpierw potwierdzić adres e-mail.");
  }
  const oldClaims = targetAuthUser.customClaims ?? {};
  if (oldClaims.companyId && oldClaims.companyId !== user.companyId) {
    throw new HttpsError("permission-denied", "To konto jest już przypisane do innej firmy.");
  }
  if (oldClaims.role === "admin") {
    throw new HttpsError("permission-denied", "Nie można zmieniać kont administratorów z poziomu katalogu pracowników.");
  }

  if (managerUid) {
    if (managerUid === uid) {
      throw new HttpsError("invalid-argument", "Pracownik nie może być własnym kierownikiem.");
    }
    const managerAuth = await auth.getUser(managerUid);
    if (managerAuth.disabled || managerAuth.customClaims?.companyId !== user.companyId ||
        managerAuth.customClaims?.role !== "manager") {
      throw new HttpsError("failed-precondition", "Wybrany kierownik nie ma aktywnej roli kierownika w tej firmie.");
    }
    const managerSnap = await db.collection("employees").doc(managerUid).get();
    if (!managerSnap.exists || managerSnap.data()?.companyId !== user.companyId ||
        managerSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil wybranego kierownika nie jest aktywny w tej firmie.");
    }
  }

  const employeeRef = db.collection("employees").doc(uid);
  const balanceRef = db.collection("leaveBalances").doc(uid);
  const auditRef = db.collection("auditLogs").doc();
  const nextClaims = { ...oldClaims, companyId: user.companyId, role };

  await auth.setCustomUserClaims(uid, nextClaims);
  try {
    await db.runTransaction(async (transaction) => {
      const [employeeSnap, balanceSnap, reportsSnap, pendingRequestsSnap] = await Promise.all([
        transaction.get(employeeRef),
        transaction.get(balanceRef),
        transaction.get(db.collection("employees").where("companyId", "==", user.companyId)
          .where("managerUid", "==", uid).limit(1)),
        transaction.get(db.collection("leaveRequests")
          .where("companyId", "==", user.companyId)
          .where("employeeUid", "==", uid)
          .where("status", "==", "pending"))
      ]);

      if (employeeSnap.exists && employeeSnap.data()?.companyId !== user.companyId) {
        throw new HttpsError("permission-denied", "Profil należy do innej firmy.");
      }
      const previousManagerUid = String(employeeSnap.data()?.managerUid ?? "");
      const previousDepartment = String(employeeSnap.data()?.department ?? "");
      const departmentChanged = !employeeSnap.exists || previousDepartment !== department;
      const departmentLockRef = db.collection("companyLocks")
        .doc(`${encodeURIComponent(user.companyId)}_departments`);
      if (departmentChanged) {
        await transaction.get(departmentLockRef);
        if (department) {
          const departmentQuery = await transaction.get(db.collection("departments")
            .where("companyId", "==", user.companyId)
            .where("name", "==", department)
            .where("active", "==", true)
            .limit(1));
          if (departmentQuery.empty) {
            throw new HttpsError("failed-precondition", "Wybrany dział nie istnieje lub jest nieaktywny.");
          }
        }
      }
      if (employeeSnap.exists && previousManagerUid !== managerUid && !pendingRequestsSnap.empty) {
        throw new HttpsError("failed-precondition", "Nie można zmienić kierownika pracownika, który ma oczekujący wniosek urlopowy. Najpierw rozpatrz wniosek.");
      }
      if (role === "employee" && reportsSnap.size > 0) {
        throw new HttpsError("failed-precondition", "Nie można odebrać roli kierownika, dopóki przypisani pracownicy nie mają innego kierownika.");
      }

      // Read the manager profile inside this transaction. Assignment changes
      // also increment a revision on both affected manager documents, making
      // them conflict with a concurrent manager deactivation transaction.
      // This prevents a report from being assigned to a manager whose account
      // is being disabled at the same time.
      const assignmentChanged = !employeeSnap.exists || previousManagerUid !== managerUid;
      const managerUidsToLock = assignmentChanged
        ? [...new Set([previousManagerUid, role === "employee" ? managerUid : ""].filter((value) => value.length > 0))]
        : [];
      const managerSnapshots = await Promise.all(managerUidsToLock.map((managerId) =>
        transaction.get(db.collection("employees").doc(managerId))
      ));
      const managerByUid = new Map(managerSnapshots.map((snapshot) => [snapshot.id, snapshot]));
      if (role === "employee") {
        const newManager = managerByUid.get(managerUid) ??
          await transaction.get(db.collection("employees").doc(managerUid));
        if (!newManager.exists || newManager.data()?.companyId !== user.companyId ||
            newManager.data()?.active !== true || newManager.data()?.role !== "manager") {
          throw new HttpsError("failed-precondition", "Wybrany kierownik nie jest aktywny w tej firmie.");
        }
      }
      if (assignmentChanged) {
        for (const managerSnapshot of managerSnapshots) {
          if (managerSnapshot.exists && managerSnapshot.data()?.companyId === user.companyId &&
              managerSnapshot.data()?.role === "manager") {
            transaction.update(managerSnapshot.ref, {
              teamAssignmentRevision: FieldValue.increment(1),
              updatedAt: FieldValue.serverTimestamp()
            });
          }
        }
      }

      const previousUsedDays = balanceSnap.exists &&
        balanceSnap.data()?.companyId === user.companyId
        ? Number(balanceSnap.data()?.usedDays ?? 0)
        : 0;
      if (!Number.isFinite(previousUsedDays) || previousUsedDays < 0 || previousUsedDays > annualLimit) {
        throw new HttpsError("failed-precondition", "Nowy limit jest niższy niż liczba wykorzystanych dni urlopu.");
      }
      const pendingDays = pendingRequestsSnap.docs.reduce((total, doc) => {
        const days = Number(doc.data().workingDays);
        if (!Number.isInteger(days) || days <= 0) {
          throw new HttpsError("data-loss", "Oczekujący wniosek zawiera nieprawidłową liczbę dni.");
        }
        return total + days;
      }, 0);
      if (annualLimit < previousUsedDays + pendingDays) {
        throw new HttpsError(
          "failed-precondition",
          "Nowy limit musi pokrywać wykorzystane dni urlopu oraz dni we wszystkich oczekujących wnioskach."
        );
      }

      if (departmentChanged) {
        transaction.set(departmentLockRef, {
          revision: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
      }

      transaction.set(employeeRef, {
        companyId: user.companyId,
        displayName,
        department,
        managerUid,
        role,
        active: true,
        updatedAt: FieldValue.serverTimestamp(),
        ...(employeeSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
      }, { merge: true });

      transaction.set(balanceRef, {
        companyId: user.companyId,
        annualLimit,
        usedDays: previousUsedDays,
        availableDays: annualLimit - previousUsedDays,
        updatedAt: FieldValue.serverTimestamp(),
        ...(balanceSnap.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
      }, { merge: true });

      transaction.create(auditRef, {
        companyId: user.companyId,
        actorUid: user.uid,
        action: "employee_profile_saved",
        targetId: uid,
        createdAt: FieldValue.serverTimestamp()
      });
    });
  } catch (error) {
    await auth.setCustomUserClaims(uid, oldClaims);
    throw error;
  }

  return { uid, role, status: "saved" };
  });
});



export const saveDepartment = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać działami.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const name = typeof data.name === "string" ? data.name.trim() : "";
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!name || name.length > 80) throw new HttpsError("invalid-argument", "Nazwa działu jest wymagana (maksymalnie 80 znaków).");

  const departmentRef = id ? db.collection("departments").doc(id) : db.collection("departments").doc();
  const departmentLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_departments`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(departmentLockRef);
    const [departments, current] = await Promise.all([
      transaction.get(db.collection("departments").where("companyId", "==", user.companyId)),
      id ? transaction.get(departmentRef) : Promise.resolve(null)
    ]);
    if (id && (!current?.exists || current.data()?.companyId !== user.companyId)) {
      throw new HttpsError("not-found", "Nie znaleziono działu w tej firmie.");
    }
    const duplicate = departments.docs.find((doc) =>
      doc.id !== id && String(doc.data().name ?? "").toLocaleLowerCase("pl") === name.toLocaleLowerCase("pl")
    );
    if (duplicate) throw new HttpsError("already-exists", "Dział o takiej nazwie już istnieje.");

    if (current?.exists) {
      const previousName = String(current.data()?.name ?? "");
      if (previousName !== name) {
        const assignedEmployees = await transaction.get(db.collection("employees")
          .where("companyId", "==", user.companyId)
          .where("department", "==", previousName)
          .limit(1));
        if (!assignedEmployees.empty) {
          throw new HttpsError("failed-precondition", "Nie można zmienić nazwy działu przypisanego do pracowników. Najpierw zmień dział w ich profilach.");
        }
      }
    }
    transaction.set(departmentLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.set(departmentRef, {
      companyId: user.companyId, name, active: true,
      updatedAt: FieldValue.serverTimestamp(),
      ...(id ? {} : { createdAt: FieldValue.serverTimestamp() })
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "department_saved",
      targetId: departmentRef.id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id: departmentRef.id, name, status: "saved" };
});

export const deleteDepartment = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać działami.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!id) throw new HttpsError("invalid-argument", "Nieprawidłowy identyfikator działu.");
  const ref = db.collection("departments").doc(id);
  const departmentLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_departments`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(departmentLockRef);
    const snap = await transaction.get(ref);
    if (!snap.exists || snap.data()?.companyId !== user.companyId) {
      throw new HttpsError("not-found", "Nie znaleziono działu.");
    }
    const name = String(snap.data()?.name ?? "");
    const employees = await transaction.get(db.collection("employees")
      .where("companyId", "==", user.companyId)
      .where("department", "==", name)
      .limit(1));
    if (!employees.empty) {
      throw new HttpsError("failed-precondition", "Nie można usunąć działu przypisanego do pracowników. Najpierw zmień ich dział.");
    }
    transaction.delete(ref);
    transaction.set(departmentLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "department_deleted",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, status: "deleted" };
});

export const saveCompanyHoliday = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać świętami firmowymi.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const date = typeof data.date === "string" ? data.date.trim() : "";
  const name = typeof data.name === "string" ? data.name.trim() : "";
  parseDateOnly(date, "date");
  if (!name || name.length > 100) throw new HttpsError("invalid-argument", "Nazwa święta jest wymagana (maksymalnie 100 znaków).");
  const id = `${encodeURIComponent(user.companyId)}_${date}`;
  const ref = db.collection("holidays").doc(id);
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(holidayLockRef);
    const existing = await transaction.get(ref);
    if (existing.exists && existing.data()?.companyId !== user.companyId) {
      throw new HttpsError("already-exists", "Nie można użyć identyfikatora święta należącego do innej firmy.");
    }
    transaction.set(holidayLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.set(ref, {
      companyId: user.companyId, date, name,
      updatedAt: FieldValue.serverTimestamp(),
      ...(existing.exists ? {} : { createdAt: FieldValue.serverTimestamp() })
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "company_holiday_saved",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, date, name, status: "saved" };
});

export const deleteCompanyHoliday = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") throw new HttpsError("permission-denied", "Tylko administrator może zarządzać świętami firmowymi.");
  const data = (request.data ?? {}) as Record<string, unknown>;
  const id = typeof data.id === "string" ? data.id.trim() : "";
  if (!id) throw new HttpsError("invalid-argument", "Nieprawidłowy identyfikator święta.");
  const ref = db.collection("holidays").doc(id);
  const holidayLockRef = db.collection("companyLocks")
    .doc(`${encodeURIComponent(user.companyId)}_holidays`);
  const auditRef = db.collection("auditLogs").doc();
  await db.runTransaction(async (transaction) => {
    await transaction.get(holidayLockRef);
    const snap = await transaction.get(ref);
    if (!snap.exists || snap.data()?.companyId !== user.companyId) {
      throw new HttpsError("not-found", "Nie znaleziono święta firmowego.");
    }
    transaction.delete(ref);
    transaction.set(holidayLockRef, {
      revision: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.create(auditRef, {
      companyId: user.companyId, actorUid: user.uid, action: "company_holiday_deleted",
      targetId: id, createdAt: FieldValue.serverTimestamp()
    });
  });
  return { id, status: "deleted" };
});

export const setEmployeeActive = onCall(async (request) => {
  const user = await requireUser(request);
  if (user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko administrator może aktywować lub dezaktywować konta.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const uid = typeof data.uid === "string" ? data.uid.trim() : "";
  const active = data.active;
  if (!uid || uid.length > 128 || uid === user.uid || typeof active !== "boolean") {
    throw new HttpsError("invalid-argument", "Wskaż konto pracownika i prawidłowy stan aktywności.");
  }

  return withEmployeeAdminLock(uid, async () => {
  const employeeRef = db.collection("employees").doc(uid);
  const auditRef = db.collection("auditLogs").doc();
  const targetAuth = await auth.getUser(uid);
  const claims = targetAuth.customClaims ?? {};
  if (claims.companyId !== user.companyId || !["employee", "manager"].includes(String(claims.role))) {
    throw new HttpsError("permission-denied", "Konto nie należy do tej firmy lub nie jest kontem pracownika/kierownika.");
  }

  const employeeSnap = await employeeRef.get();
  if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId) {
    throw new HttpsError("not-found", "Nie znaleziono profilu pracownika w tej firmie.");
  }
  const employee = employeeSnap.data()!;
  const currentlyActive = employee.active === true;
  if (currentlyActive === active && targetAuth.disabled === !active) {
    return { uid, active, status: "unchanged" };
  }

  if (active && claims.role === "employee") {
    const managerUid = String(employee.managerUid ?? "");
    if (!managerUid || managerUid === uid) {
      throw new HttpsError("failed-precondition", "Przed aktywacją pracownika przypisz mu bezpośredniego kierownika.");
    }
    const managerAuth = await auth.getUser(managerUid);
    const managerProfile = await db.collection("employees").doc(managerUid).get();
    if (managerAuth.disabled || managerAuth.customClaims?.companyId !== user.companyId ||
        managerAuth.customClaims?.role !== "manager" || !managerProfile.exists ||
        managerProfile.data()?.companyId !== user.companyId || managerProfile.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Pracownik może być aktywowany tylko z aktywnym kierownikiem.");
    }
  }

  const previousDisabled = targetAuth.disabled;
  await auth.updateUser(uid, { disabled: !active });
  try {
    await db.runTransaction(async (transaction) => {
      const currentEmployee = await transaction.get(employeeRef);
      if (!currentEmployee.exists || currentEmployee.data()?.companyId !== user.companyId) {
        throw new HttpsError("not-found", "Profil pracownika nie jest już dostępny.");
      }

      // Re-check and lock the assigned manager in the same transaction as
      // employee activation. A concurrent manager deactivation must conflict
      // with this write rather than leave an active employee without a manager.
      let lockAssignedManager = () => {};
      if (active && claims.role === "employee") {
        const managerUid = String(currentEmployee.data()?.managerUid ?? "");
        if (!managerUid || managerUid === uid) {
          throw new HttpsError("failed-precondition", "Przed aktywacją pracownika przypisz mu bezpośredniego kierownika.");
        }
        const managerRef = db.collection("employees").doc(managerUid);
        const managerSnapshot = await transaction.get(managerRef);
        if (!managerSnapshot.exists || managerSnapshot.data()?.companyId !== user.companyId ||
            managerSnapshot.data()?.active !== true || managerSnapshot.data()?.role !== "manager") {
          throw new HttpsError("failed-precondition", "Pracownik może być aktywowany tylko z aktywnym kierownikiem.");
        }
        lockAssignedManager = () => transaction.update(managerRef, {
          teamAssignmentRevision: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp()
        });
      }

      if (!active) {
        const [reports, pendingRequests] = await Promise.all([
          transaction.get(db.collection("employees")
            .where("companyId", "==", user.companyId)
            .where("managerUid", "==", uid)
            .where("active", "==", true)
            .limit(1)),
          transaction.get(db.collection("leaveRequests")
            .where("companyId", "==", user.companyId)
            .where("employeeUid", "==", uid)
            .where("status", "==", "pending")
            .limit(1))
        ]);
        if (claims.role === "manager" && !reports.empty) {
          throw new HttpsError("failed-precondition", "Nie można dezaktywować kierownika z aktywnymi podległymi pracownikami. Najpierw przypisz ich do innego kierownika.");
        }
        if (!pendingRequests.empty) {
          throw new HttpsError("failed-precondition", "Pracownik ma oczekujący wniosek urlopowy. Rozpatrz go przed dezaktywacją.");
        }
      }

      lockAssignedManager();
      transaction.update(employeeRef, {
        active,
        updatedAt: FieldValue.serverTimestamp()
      });
      transaction.create(auditRef, {
        companyId: user.companyId,
        actorUid: user.uid,
        action: active ? "employee_reactivated" : "employee_deactivated",
        targetId: uid,
        createdAt: FieldValue.serverTimestamp()
      });
    });
  } catch (error) {
    await auth.updateUser(uid, { disabled: previousDisabled });
    throw error;
  }

  return { uid, active, status: active ? "activated" : "deactivated" };
  });
});

async function decideLeaveRequest(
  request: CallableRequest<unknown>,
  nextStatus: "approved" | "rejected"
) {
  const user = await requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Tylko kierownik lub administrator może rozpatrywać wnioski.");
  }

  const data = (request.data ?? {}) as Record<string, unknown>;
  const requestId = typeof data.requestId === "string" ? data.requestId.trim() : "";
  if (!requestId || requestId.length > 128) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy identyfikator wniosku.");
  }

  const requestRef = db.collection("leaveRequests").doc(requestId);
  const auditRef = db.collection("auditLogs").doc();

  const employeeUid = await db.runTransaction(async (transaction) => {
    const requestSnap = await transaction.get(requestRef);
    if (!requestSnap.exists) {
      throw new HttpsError("not-found", "Nie znaleziono wniosku.");
    }

    const leave = requestSnap.data()!;
    if (leave.companyId !== user.companyId) {
      throw new HttpsError("permission-denied", "Wniosek należy do innej firmy.");
    }
    if (user.role === "manager" && leave.managerUid !== user.uid) {
      throw new HttpsError("permission-denied", "Możesz rozpatrywać wyłącznie wnioski podległych pracowników.");
    }
    if (leave.status !== "pending") {
      throw new HttpsError("failed-precondition", "Ten wniosek został już rozpatrzony.");
    }

    const employeeUid = String(leave.employeeUid ?? "");
    if (!employeeUid || employeeUid.length > 128) {
      throw new HttpsError("data-loss", "Wniosek zawiera nieprawidłowe dane pracownika.");
    }

    // Re-check the employee's company and current manager assignment at decision time.
    // This prevents stale or tampered request routing from authorizing a decision.
    const employeeRef = db.collection("employees").doc(employeeUid);
    const employeeSnap = await transaction.get(employeeRef);
    if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId ||
        employeeSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil pracownika nie jest aktywny w tej firmie.");
    }
    if (user.role === "manager" && employeeSnap.data()?.managerUid !== user.uid) {
      throw new HttpsError("permission-denied", "Pracownik nie jest już przypisany do Twojego zespołu.");
    }
    if (String(leave.managerUid ?? "") !== String(employeeSnap.data()?.managerUid ?? "")) {
      throw new HttpsError("failed-precondition", "Przypisanie kierownika zmieniło się. Odśwież listę wniosków.");
    }

    if (nextStatus === "approved") {
      const days = Number(leave.workingDays);
      if (!Number.isInteger(days) || days <= 0) {
        throw new HttpsError("data-loss", "Wniosek zawiera nieprawidłową liczbę dni.");
      }
      const balanceRef = db.collection("leaveBalances").doc(employeeUid);
      const balanceSnap = await transaction.get(balanceRef);
      if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
        throw new HttpsError("failed-precondition", "Nie znaleziono salda pracownika.");
      }
      const balance = balanceSnap.data()!;
      const availableDays = Number(balance.availableDays);
      const usedDays = Number(balance.usedDays ?? 0);
      if (!Number.isInteger(availableDays) || availableDays < days ||
          !Number.isInteger(usedDays) || usedDays < 0) {
        throw new HttpsError("failed-precondition", "Saldo pracownika jest nieprawidłowe lub niewystarczające do zatwierdzenia.");
      }
      transaction.update(balanceRef, {
        availableDays: availableDays - days,
        usedDays: usedDays + days,
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    transaction.update(requestRef, {
      status: nextStatus,
      decidedBy: user.uid,
      decidedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
    transaction.create(auditRef, {
      companyId: user.companyId,
      actorUid: user.uid,
      action: nextStatus === "approved" ? "leave_request_approved" : "leave_request_rejected",
      targetId: requestId,
      createdAt: FieldValue.serverTimestamp()
    });
    return employeeUid;
  });

  await notifyUser(employeeUid,
    nextStatus === "approved" ? "Wniosek urlopowy zatwierdzony" : "Wniosek urlopowy odrzucony",
    nextStatus === "approved" ? "Twój wniosek urlopowy został zatwierdzony." : "Twój wniosek urlopowy został odrzucony.",
    { type: nextStatus === "approved" ? "leave_request_approved" : "leave_request_rejected", requestId }
  );
  return { requestId, status: nextStatus };
}

export const approveLeaveRequest = onCall(async (request) =>
  decideLeaveRequest(request, "approved")
);

export const rejectLeaveRequest = onCall(async (request) =>
  decideLeaveRequest(request, "rejected")
);
