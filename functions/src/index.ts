import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { setGlobalOptions } from "firebase-functions/v2";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
setGlobalOptions({ region: "europe-west1", maxInstances: 10 });

const db = getFirestore();

type UserContext = {
  uid: string;
  companyId: string;
  role: string;
};

function requireUser(request: CallableRequest<unknown>): UserContext {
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

function dateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function polishHolidays(year: number): Set<string> {
  const easter = easterSunday(year);
  const fixed = [
    `${year}-01-01`, `${year}-01-06`,
    `${year}-05-01`, `${year}-05-03`,
    `${year}-08-15`, `${year}-11-01`, `${year}-11-11`,
    `${year}-12-24`, `${year}-12-25`, `${year}-12-26`
  ];
  return new Set([
    ...fixed,
    dateKey(easter),
    dateKey(addDays(easter, 1)),
    dateKey(addDays(easter, 49)),
    dateKey(addDays(easter, 60))
  ]);
}

function countWorkingDays(start: Date, end: Date, companyHolidayDates: Set<string>): number {
  const holidays = new Set<string>(companyHolidayDates);
  for (let year = start.getUTCFullYear(); year <= end.getUTCFullYear(); year++) {
    for (const day of polishHolidays(year)) holidays.add(day);
  }

  let count = 0;
  for (let day = new Date(start); day <= end; day = addDays(day, 1)) {
    const weekday = day.getUTCDay();
    const key = dateKey(day);
    if (weekday !== 0 && weekday !== 6 && !holidays.has(key)) count++;
  }
  return count;
}

function overlaps(startA: string, endA: string, startB: string, endB: string): boolean {
  return startA <= endB && startB <= endA;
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
  const user = requireUser(request);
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
  const requestsQuery = db.collection("leaveRequests").where("employeeUid", "==", user.uid);
  const holidaysQuery = db.collection("holidays").where("companyId", "==", user.companyId);
  const newRequestRef = db.collection("leaveRequests").doc();
  const auditRef = db.collection("auditLogs").doc();

  const result = await db.runTransaction(async (transaction) => {
    const [employeeSnap, balanceSnap, requestsSnap, holidaysSnap] = await Promise.all([
      transaction.get(employeeRef),
      transaction.get(balanceRef),
      transaction.get(requestsQuery),
      transaction.get(holidaysQuery)
    ]);

    if (!employeeSnap.exists || employeeSnap.data()?.companyId !== user.companyId || employeeSnap.data()?.active !== true) {
      throw new HttpsError("failed-precondition", "Profil pracownika jest nieaktywny lub nieprawidłowy.");
    }
    const employee = employeeSnap.data()!;
    const managerUid = String(employee.managerUid ?? "");
    if (!managerUid) {
      throw new HttpsError("failed-precondition", "Pracownik nie ma przypisanego kierownika.");
    }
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
    const pendingDays = existing
      .filter((item) => item.status === "pending")
      .reduce((sum, item) => sum + Number(item.workingDays || 0), 0);
    if (!Number.isFinite(availableDays) || workingDays > availableDays - pendingDays) {
      throw new HttpsError("failed-precondition", "Brak wystarczającego dostępnego limitu urlopu.");
    }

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

    return { requestId: newRequestRef.id, workingDays };
  });

  return { ...result, status: "pending" };
});

export const getMyLeaveData = onCall(async (request) => {
  const user = requireUser(request);
  const employeeRef = db.collection("employees").doc(user.uid);
  const balanceRef = db.collection("leaveBalances").doc(user.uid);
  const requestsQuery = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("employeeUid", "==", user.uid)
    .limit(50);

  const [employeeSnap, balanceSnap, requestsSnap] = await Promise.all([
    employeeRef.get(),
    balanceRef.get(),
    requestsQuery.get()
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
  const requests = requestsSnap.docs.map((doc) => {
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
    requests
  };
});

export const getPendingLeaveRequests = onCall(async (request) => {
  const user = requireUser(request);
  if (user.role !== "manager" && user.role !== "admin") {
    throw new HttpsError("permission-denied", "Lista oczekujących wniosków jest dostępna dla kierownika lub administratora.");
  }

  let query = db.collection("leaveRequests")
    .where("companyId", "==", user.companyId)
    .where("status", "==", "pending");
  if (user.role === "manager") {
    query = query.where("managerUid", "==", user.uid);
  }

  const snapshot = await query.limit(100).get();
  const requests = await Promise.all(snapshot.docs.map(async (doc) => {
    const item = doc.data();
    const employeeUid = String(item.employeeUid ?? "");
    const employeeSnap = employeeUid
      ? await db.collection("employees").doc(employeeUid).get()
      : null;
    const employee = employeeSnap?.exists && employeeSnap.data()?.companyId === user.companyId
      ? employeeSnap.data()
      : undefined;

    return {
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
    };
  }));

  requests.sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
  return { requests };
});

async function decideLeaveRequest(
  request: CallableRequest<unknown>,
  nextStatus: "approved" | "rejected"
) {
  const user = requireUser(request);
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

  await db.runTransaction(async (transaction) => {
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

    if (nextStatus === "approved") {
      const employeeUid = String(leave.employeeUid ?? "");
      const days = Number(leave.workingDays);
      if (!employeeUid || !Number.isInteger(days) || days <= 0) {
        throw new HttpsError("data-loss", "Wniosek zawiera nieprawidłowe dane.");
      }
      const balanceRef = db.collection("leaveBalances").doc(employeeUid);
      const balanceSnap = await transaction.get(balanceRef);
      if (!balanceSnap.exists || balanceSnap.data()?.companyId !== user.companyId) {
        throw new HttpsError("failed-precondition", "Nie znaleziono salda pracownika.");
      }
      const balance = balanceSnap.data()!;
      const availableDays = Number(balance.availableDays);
      if (!Number.isFinite(availableDays) || availableDays < days) {
        throw new HttpsError("failed-precondition", "Saldo pracownika jest niewystarczające do zatwierdzenia.");
      }
      const usedDays = Number(balance.usedDays || 0);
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
  });

  return { requestId, status: nextStatus };
}

export const approveLeaveRequest = onCall(async (request) =>
  decideLeaveRequest(request, "approved")
);

export const rejectLeaveRequest = onCall(async (request) =>
  decideLeaveRequest(request, "rejected")
);
