const assert = require("node:assert/strict");
const test = require("node:test");

const projectId = "leavemanager-a31a2";
const authBase = "http://127.0.0.1:9099";
const functionsBase = `http://127.0.0.1:5001/${projectId}/europe-west1`;
const firestoreBase = `http://127.0.0.1:8080/v1/projects/${projectId}/databases/(default)/documents`;
const apiKey = "fake-api-key";
const password = "TestOnly-2026!";

async function signIn(email) {
  const response = await fetch(
    `${authBase}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    }
  );
  const body = await response.json();
  assert.equal(response.ok, true, `Auth emulator login failed: ${JSON.stringify(body)}`);
  assert.ok(body.idToken, "Auth emulator did not return an ID token");
  return { idToken: body.idToken, uid: body.localId };
}

async function firestoreRequest(method, path, token, body) {
  const response = await fetch(`${firestoreBase}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

async function callFunction(name, token, data = {}) {
  const response = await fetch(`${functionsBase}/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ data })
  });
  const body = await response.json();
  return { status: response.status, body };
}

function resultOf(response) {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(response.body.result, JSON.stringify(response.body));
  return response.body.result;
}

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

function monthBounds(monthDate) {
  const [year, month] = monthDate.slice(0, 7).split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    month: `${year}-${String(month).padStart(2, "0")}`,
    start: `${year}-${String(month).padStart(2, "0")}-01`,
    end: `${year}-${String(month).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`
  };
}

async function readHolidayRevision(companyId) {
  const lockId = `${encodeURIComponent(companyId)}_holidays`;
  const response = await firestoreRequest("GET", `companyLocks/${lockId}`, "owner");
  if (response.status === 404) return 0;
  assert.equal(response.status, 200, `Could not read emulator holiday lock: ${JSON.stringify(response.body)}`);
  return Number(response.body.fields?.revision?.integerValue ?? 0);
}

test("Firebase emulator end-to-end employee, manager and admin workflow", async () => {
  const [employee, employee2, manager, manager2, admin, outsider, unverified] = await Promise.all([
    signIn("pracownik1@leavemanager.test"),
    signIn("pracownik2@leavemanager.test"),
    signIn("manager@leavemanager.test"),
    signIn("manager2@leavemanager.test"),
    signIn("admin@leavemanager.test"),
    signIn("pracownik-inna-firma@leavemanager.test"),
    signIn("niezweryfikowany@leavemanager.test")
  ]);
  const employeeToken = employee.idToken;
  const managerToken = manager.idToken;
  const adminToken = admin.idToken;

  const deviceTokenForTest = "local-emulator-device-token-1234567890";
  const tokenRegistration = resultOf(await callFunction("registerFcmToken", employeeToken, { token: deviceTokenForTest }));
  assert.equal(tokenRegistration.status, "registered");
  const repeatedTokenRegistration = resultOf(await callFunction("registerFcmToken", employeeToken, { token: deviceTokenForTest }));
  assert.equal(repeatedTokenRegistration.status, "registered",
    "Registering the same device token more than once must be idempotent");
  const tokenRemoval = resultOf(await callFunction("unregisterFcmToken", employeeToken, { token: deviceTokenForTest }));
  assert.equal(tokenRemoval.status, "unregistered");
  const repeatedTokenRemoval = resultOf(await callFunction("unregisterFcmToken", employeeToken, { token: deviceTokenForTest }));
  assert.equal(repeatedTokenRemoval.status, "unregistered",
    "Unregistering an already-removed device token must be idempotent");
  const shortDeviceToken = await callFunction("registerFcmToken", employeeToken, { token: "too-short" });
  assert.equal(shortDeviceToken.status, 400);
  assert.equal(shortDeviceToken.body.error?.status, "INVALID_ARGUMENT");
  const missingDeviceToken = await callFunction("unregisterFcmToken", employeeToken, {});
  assert.equal(missingDeviceToken.status, 400);
  assert.equal(missingDeviceToken.body.error?.status, "INVALID_ARGUMENT");
  const unverifiedDeviceToken = await callFunction("registerFcmToken", unverified.idToken, {
    token: "unverified-emulator-device-token-123456789"
  });
  assert.equal(unverifiedDeviceToken.status, 400);
  assert.equal(unverifiedDeviceToken.body.error?.status, "FAILED_PRECONDITION");

  // Firestore rules: own data and direct reports are readable, cross-employee
  // data and all client-side writes to protected records are denied.
  assert.equal((await firestoreRequest("GET", `employees/${employee.uid}`, employeeToken)).status, 200);
  assert.equal((await firestoreRequest("GET", `leaveBalances/${employee.uid}`, employeeToken)).status, 200);
  assert.equal((await firestoreRequest("GET", `employees/${employee.uid}`, employee2.idToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `employees/${employee.uid}`, managerToken)).status, 200);
  assert.equal((await firestoreRequest("GET", `employees/${employee.uid}`, outsider.idToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `employees/${outsider.uid}`, outsider.idToken)).status, 200);
  assert.equal((await firestoreRequest("GET", `leaveBalances/${employee.uid}`, outsider.idToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `companies/demo-company`, outsider.idToken)).status, 403);
  // Even a user with a valid company role and an existing profile cannot read data before email verification.
  assert.equal((await firestoreRequest("GET", `employees/${unverified.uid}`, unverified.idToken)).status, 403);
  const unverifiedData = await callFunction("getMyLeaveData", unverified.idToken);
  assert.equal(unverifiedData.status, 400);
  assert.equal(unverifiedData.body.error?.status, "FAILED_PRECONDITION");
  const unverifiedSubmission = await callFunction("submitLeaveRequest", unverified.idToken, {
    startDate: workdayOffset(5), endDate: nextWorkday(workdayOffset(5)), note: "Konto bez weryfikacji"
  });
  assert.equal(unverifiedSubmission.status, 400);
  assert.equal(unverifiedSubmission.body.error?.status, "FAILED_PRECONDITION");
  assert.equal((await firestoreRequest("PATCH", `leaveBalances/${employee.uid}?updateMask.fieldPaths=availableDays`, employeeToken, {
    fields: { availableDays: { integerValue: "999" } }
  })).status, 403);
  assert.equal((await firestoreRequest("PATCH", "leaveRequests/demo-pending-request?updateMask.fieldPaths=status", employeeToken, {
    fields: { status: { stringValue: "approved" } }
  })).status, 403);
  assert.equal((await firestoreRequest("GET", `userDevices/${employee.uid}/tokens/test-token`, employeeToken)).status, 403);
  assert.equal((await firestoreRequest("PATCH", `userDevices/${employee.uid}/tokens/test-token`, employeeToken, {
    fields: { token: { stringValue: "forged-token-value-123456789" } }
  })).status, 403);

  const employeeData = resultOf(await callFunction("getMyLeaveData", employeeToken));
  assert.equal(employeeData.role, "employee");
  assert.equal(employeeData.balance.availableDays, 26);
  assert.equal(employeeData.employee.displayName, "Anna Testowa");

  const employeeManagerListDenied = await callFunction("getManagerLeaveRequests", employeeToken, { status: "all" });
  assert.equal(employeeManagerListDenied.status, 403);
  assert.equal(employeeManagerListDenied.body.error?.status, "PERMISSION_DENIED");
  const invalidManagerStatus = await callFunction("getManagerLeaveRequests", managerToken, { status: "cancelled" });
  assert.equal(invalidManagerStatus.status, 400);
  assert.equal(invalidManagerStatus.body.error?.status, "INVALID_ARGUMENT");
  const managerAllRequestsBefore = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "all" }));
  assert.ok(managerAllRequestsBefore.requests.some((item) => item.id === "demo-pending-request" && item.status === "pending"));
  const managerPendingOnly = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "pending" }));
  assert.ok(managerPendingOnly.requests.every((item) => item.status === "pending"));
  const adminAllRequests = resultOf(await callFunction("getManagerLeaveRequests", adminToken, { status: "all" }));
  assert.ok(adminAllRequests.requests.some((item) => item.id === "demo-pending-request"));

  const managerQueueBefore = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(managerQueueBefore.requests.some((item) => item.id === "demo-pending-request"));

  const outsiderQueue = await callFunction("getPendingLeaveRequests", outsider.idToken);
  assert.equal(outsiderQueue.status, 403);
  assert.equal(outsiderQueue.body.error?.status, "PERMISSION_DENIED");

  const forbiddenQueue = await callFunction("getPendingLeaveRequests", employeeToken);
  assert.equal(forbiddenQueue.status, 403);
  assert.equal(forbiddenQueue.body.error?.status, "PERMISSION_DENIED");

  // Date validation must reject impossible dates, past dates, reversed ranges
  // and requests longer than the documented 367-calendar-day maximum.
  const impossibleDate = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: "2027-02-29", endDate: "2027-03-01", note: "Nieistniejąca data"
  });
  assert.equal(impossibleDate.status, 400);
  assert.equal(impossibleDate.body.error?.status, "INVALID_ARGUMENT");
  const pastDate = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: dateOffset(-1), endDate: dateOffset(-1), note: "Data z przeszłości"
  });
  assert.equal(pastDate.status, 400);
  assert.equal(pastDate.body.error?.status, "INVALID_ARGUMENT");
  const reversedRange = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: dateOffset(2), endDate: dateOffset(1), note: "Odwrócony zakres"
  });
  assert.equal(reversedRange.status, 400);
  assert.equal(reversedRange.body.error?.status, "INVALID_ARGUMENT");
  const excessiveRange = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: dateOffset(1), endDate: dateOffset(368), note: "Zakres dłuższy niż 367 dni"
  });
  assert.equal(excessiveRange.status, 400);
  assert.equal(excessiveRange.body.error?.status, "INVALID_ARGUMENT");

  const submitted = resultOf(await callFunction("submitLeaveRequest", employeeToken, {
    startDate: workdayOffset(20),
    endDate: nextWorkday(workdayOffset(20)),
    note: "Test integracyjny emulatora"
  }));
  assert.equal(submitted.status, "pending");
  assert.equal(submitted.workingDays, 2);
  assert.ok(submitted.requestId);

  const invalidManagerPageSize = await callFunction("getManagerLeaveRequests", managerToken, { status: "all", limit: 101 });
  assert.equal(invalidManagerPageSize.status, 400);
  assert.equal(invalidManagerPageSize.body.error?.status, "INVALID_ARGUMENT");
  const managerFirstPage = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "all", limit: 1 }));
  assert.equal(managerFirstPage.requests.length, 1);
  assert.ok(managerFirstPage.nextCursor, "First page should return a cursor when more requests exist");
  const managerSecondPage = resultOf(await callFunction("getManagerLeaveRequests", managerToken, {
    status: "all", limit: 1, cursor: managerFirstPage.nextCursor
  }));
  assert.equal(managerSecondPage.requests.length, 1);
  assert.notEqual(managerFirstPage.requests[0].id, managerSecondPage.requests[0].id);
  assert.equal(managerSecondPage.nextCursor, null);
  const invalidManagerCursor = await callFunction("getManagerLeaveRequests", managerToken, {
    status: "all", cursor: "does-not-exist"
  });
  assert.equal(invalidManagerCursor.status, 400);
  assert.equal(invalidManagerCursor.body.error?.status, "INVALID_ARGUMENT");

  // A cursor issued for one status filter must not be reusable with another filter.
  const pendingCursorSource = resultOf(await callFunction("getManagerLeaveRequests", managerToken, {
    status: "pending", limit: 1
  }));
  assert.ok(pendingCursorSource.nextCursor, "Pending requests should provide a cursor for this fixture");
  const crossStatusCursor = await callFunction("getManagerLeaveRequests", managerToken, {
    status: "approved", cursor: pendingCursorSource.nextCursor
  });
  assert.equal(crossStatusCursor.status, 400);
  assert.equal(crossStatusCursor.body.error?.status, "INVALID_ARGUMENT");

  // Concurrent overlapping submissions for one employee must be serialized.
  // Exactly one request may be created even when both transactions start together.
  const concurrentRange = { startDate: workdayOffset(90), endDate: nextWorkday(workdayOffset(90)), note: "Równoległy test nakładania" };
  const concurrentSubmissions = await Promise.all([
    callFunction("submitLeaveRequest", employee2.idToken, concurrentRange),
    callFunction("submitLeaveRequest", employee2.idToken, concurrentRange)
  ]);
  assert.equal(concurrentSubmissions.filter((item) => item.status === 200).length, 1);
  assert.equal(concurrentSubmissions.filter((item) =>
    item.status === 409 && item.body.error?.status === "ALREADY_EXISTS"
  ).length, 1);
  const concurrentWinner = concurrentSubmissions.find((item) => item.status === 200);
  assert.ok(concurrentWinner?.body.result?.requestId, "The winning concurrent submission should expose its request ID");
  const concurrentRequestRejected = resultOf(await callFunction("rejectLeaveRequest", managerToken, {
    requestId: concurrentWinner.body.result.requestId
  }));
  assert.equal(concurrentRequestRejected.status, "rejected");

  // Competing manager decisions must be atomic: approval and rejection cannot
  // both win, and the balance must change only when approval wins.
  const decisionRaceRequest = resultOf(await callFunction("submitLeaveRequest", employee2.idToken, {
    startDate: workdayOffset(120), endDate: nextWorkday(workdayOffset(120)), note: "Test równoczesnych decyzji"
  }));
  const decisionRace = await Promise.all([
    callFunction("approveLeaveRequest", managerToken, { requestId: decisionRaceRequest.requestId }),
    callFunction("rejectLeaveRequest", managerToken, { requestId: decisionRaceRequest.requestId })
  ]);
  assert.equal(decisionRace.filter((item) => item.status === 200).length, 1);
  assert.equal(decisionRace.filter((item) =>
    item.status === 400 && item.body.error?.status === "FAILED_PRECONDITION"
  ).length, 1);
  const employee2AfterDecisionRace = resultOf(await callFunction("getMyLeaveData", employee2.idToken));
  const decidedRaceRequest = employee2AfterDecisionRace.requests.find((item) => item.id === decisionRaceRequest.requestId);
  assert.ok(decidedRaceRequest);
  assert.ok(["approved", "rejected"].includes(decidedRaceRequest.status));
  assert.equal(employee2AfterDecisionRace.balance.usedDays, decidedRaceRequest.status === "approved" ? 2 : 0);

  // Two distinct pending requests may compete for the same remaining balance.
  // With only two days available, exactly one two-day approval may succeed.
  const employee2UsedBeforeBalanceRace = employee2AfterDecisionRace.balance.usedDays;
  const balanceRaceRequests = await Promise.all([
    callFunction("submitLeaveRequest", employee2.idToken, {
      startDate: workdayOffset(150), endDate: nextWorkday(workdayOffset(150)), note: "Pierwszy wniosek w teście salda"
    }),
    callFunction("submitLeaveRequest", employee2.idToken, {
      startDate: workdayOffset(157), endDate: nextWorkday(workdayOffset(157)), note: "Drugi wniosek w teście salda"
    })
  ]);
  assert.equal(balanceRaceRequests.filter((item) => item.status === 200).length, 2,
    "Both non-overlapping requests should be submitted");
  const constrainedBalance = await firestoreRequest(
    "PATCH",
    `leaveBalances/${employee2.uid}?updateMask.fieldPaths=availableDays`,
    "owner",
    { fields: { availableDays: { integerValue: "2" } } }
  );
  assert.equal(constrainedBalance.status, 200,
    `Could not constrain emulator balance for race test: ${JSON.stringify(constrainedBalance.body)}`);
  const competingApprovals = await Promise.all(balanceRaceRequests.map((item) =>
    callFunction("approveLeaveRequest", managerToken, { requestId: item.body.result.requestId })
  ));
  assert.equal(competingApprovals.filter((item) => item.status === 200).length, 1,
    "Only one two-day request may consume a two-day balance");
  assert.equal(competingApprovals.filter((item) =>
    item.status === 400 && item.body.error?.status === "FAILED_PRECONDITION"
  ).length, 1, "The competing approval must fail after the balance is consumed");
  const employee2AfterBalanceRace = resultOf(await callFunction("getMyLeaveData", employee2.idToken));
  const balanceRaceStates = balanceRaceRequests.map((item) =>
    employee2AfterBalanceRace.requests.find((request) => request.id === item.body.result.requestId)?.status
  );
  assert.equal(balanceRaceStates.filter((status) => status === "approved").length, 1);
  assert.equal(balanceRaceStates.filter((status) => status === "pending").length, 1);
  assert.equal(employee2AfterBalanceRace.balance.availableDays, 0);
  assert.equal(employee2AfterBalanceRace.balance.usedDays, employee2UsedBeforeBalanceRace + 2);
  const stillPendingBalanceRace = balanceRaceRequests.find((item) =>
    employee2AfterBalanceRace.requests.find((request) => request.id === item.body.result.requestId)?.status === "pending"
  );
  assert.ok(stillPendingBalanceRace, "The request that lost the balance race should remain pending");
  const cleanedBalanceRaceRequest = resultOf(await callFunction("rejectLeaveRequest", managerToken, {
    requestId: stillPendingBalanceRace.body.result.requestId
  }));
  assert.equal(cleanedBalanceRaceRequest.status, "rejected");

  const seededCalendar = monthBounds(workdayOffset(2));
  const submittedCalendar = monthBounds(workdayOffset(20));
  const employeeCalendarDenied = await callFunction("getTeamLeaveCalendar", employeeToken, { month: seededCalendar.month });
  assert.equal(employeeCalendarDenied.status, 403);
  assert.equal(employeeCalendarDenied.body.error?.status, "PERMISSION_DENIED");
  const invalidCalendarMonth = await callFunction("getTeamLeaveCalendar", managerToken, { month: "2027-13" });
  assert.equal(invalidCalendarMonth.status, 400);
  assert.equal(invalidCalendarMonth.body.error?.status, "INVALID_ARGUMENT");
  const managerCalendarBefore = resultOf(await callFunction("getTeamLeaveCalendar", managerToken, { month: seededCalendar.month }));
  assert.equal(managerCalendarBefore.monthStart, seededCalendar.start);
  assert.equal(managerCalendarBefore.monthEnd, seededCalendar.end);
  assert.ok(managerCalendarBefore.absences.some((item) =>
    item.id === "demo-pending-request" && item.employeeName === "Anna Testowa" && item.status === "pending"
  ));
  const adminCalendar = resultOf(await callFunction("getTeamLeaveCalendar", adminToken, { month: seededCalendar.month }));
  assert.ok(adminCalendar.absences.some((item) => item.id === "demo-pending-request"));

  const managerQueueAfter = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(managerQueueAfter.requests.some((item) => item.id === submitted.requestId));

  // Pending queue pagination must expose every request in a stable order.
  const pendingQueueFirstPage = resultOf(await callFunction("getPendingLeaveRequests", managerToken, { limit: 1 }));
  assert.equal(pendingQueueFirstPage.requests.length, 1);
  assert.equal(pendingQueueFirstPage.hasMore, true);
  assert.ok(pendingQueueFirstPage.nextCursor);
  // A manager must not reuse a cursor issued for another manager's queue.
  const crossManagerPendingCursor = await callFunction("getPendingLeaveRequests", manager2.idToken, {
    limit: 1, cursor: pendingQueueFirstPage.nextCursor
  });
  assert.equal(crossManagerPendingCursor.status, 400);
  assert.equal(crossManagerPendingCursor.body.error?.status, "INVALID_ARGUMENT");
  const pendingQueueSecondPage = resultOf(await callFunction("getPendingLeaveRequests", managerToken, {
    limit: 1, cursor: pendingQueueFirstPage.nextCursor
  }));
  assert.equal(pendingQueueSecondPage.requests.length, 1);
  assert.notEqual(pendingQueueFirstPage.requests[0].id, pendingQueueSecondPage.requests[0].id);
  assert.equal(pendingQueueSecondPage.hasMore, false);
  assert.equal(pendingQueueSecondPage.nextCursor, null);
  const invalidPendingQueueCursor = await callFunction("getPendingLeaveRequests", managerToken, {
    cursor: "does-not-exist"
  });
  assert.equal(invalidPendingQueueCursor.status, 400);
  assert.equal(invalidPendingQueueCursor.body.error?.status, "INVALID_ARGUMENT");
  const invalidPendingQueueLimit = await callFunction("getPendingLeaveRequests", managerToken, { limit: 101 });
  assert.equal(invalidPendingQueueLimit.status, 400);
  assert.equal(invalidPendingQueueLimit.body.error?.status, "INVALID_ARGUMENT");

  const approved = resultOf(await callFunction("approveLeaveRequest", managerToken, {
    requestId: submitted.requestId
  }));
  assert.equal(approved.status, "approved");
  const managerApprovedRequests = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "approved" }));
  assert.ok(managerApprovedRequests.requests.some((item) => item.id === submitted.requestId && item.status === "approved"));
  const managerPendingAfterApproval = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "pending" }));
  assert.ok(!managerPendingAfterApproval.requests.some((item) => item.id === submitted.requestId));

  const managerCalendarAfterApproval = resultOf(await callFunction("getTeamLeaveCalendar", managerToken, { month: submittedCalendar.month }));
  assert.ok(managerCalendarAfterApproval.absences.some((item) =>
    item.id === submitted.requestId && item.status === "approved" && item.employeeName === "Anna Testowa"
  ));


  const doubleApproval = await callFunction("approveLeaveRequest", managerToken, {
    requestId: submitted.requestId
  });
  assert.equal(doubleApproval.status, 400);
  assert.equal(doubleApproval.body.error?.status, "FAILED_PRECONDITION");

  // An approved date range cannot be requested again.
  const overlapping = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: nextWorkday(workdayOffset(20)),
    endDate: nextWorkday(nextWorkday(workdayOffset(20))),
    note: "Test nakładania terminów"
  });
  assert.equal(overlapping.status, 409);
  assert.equal(overlapping.body.error?.status, "ALREADY_EXISTS");

  // A request requiring 25 working days must fail after the balance falls to 24.
  const insufficientBalance = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: workdayOffset(180),
    endDate: addCalendarDays(workdayOffset(180), 34),
    note: "Test niewystarczającego salda"
  });
  assert.equal(insufficientBalance.status, 400);
  assert.equal(insufficientBalance.body.error?.status, "FAILED_PRECONDITION");

  // Manager can reject a pending request, but cannot decide it twice.
  const rejected = resultOf(await callFunction("rejectLeaveRequest", managerToken, {
    requestId: "demo-pending-request"
  }));
  assert.equal(rejected.status, "rejected");
  const doubleRejection = await callFunction("rejectLeaveRequest", managerToken, {
    requestId: "demo-pending-request"
  });
  assert.equal(doubleRejection.status, 400);
  assert.equal(doubleRejection.body.error?.status, "FAILED_PRECONDITION");

  const employeeAfter = resultOf(await callFunction("getMyLeaveData", employeeToken));
  assert.equal(employeeAfter.balance.availableDays, 24);
  assert.equal(employeeAfter.balance.usedDays, 2);
  assert.ok(employeeAfter.requests.some((item) =>
    item.id === submitted.requestId && item.status === "approved"
  ));

  // Employee history is paginated and cursors are bound to the authenticated employee.
  const employeePageOne = resultOf(await callFunction("getMyLeaveData", employeeToken, { limit: 1 }));
  assert.equal(employeePageOne.requests.length, 1);
  assert.ok(employeePageOne.nextCursor, "Employee history should expose a cursor when more records exist");
  const employeePageTwo = resultOf(await callFunction("getMyLeaveData", employeeToken, {
    limit: 1, cursor: employeePageOne.nextCursor
  }));
  assert.equal(employeePageTwo.requests.length, 1);
  assert.notEqual(employeePageTwo.requests[0].id, employeePageOne.requests[0].id);
  const employeeCrossUserCursor = await callFunction("getMyLeaveData", outsider.idToken, {
    cursor: employeePageOne.nextCursor
  });
  assert.equal(employeeCrossUserCursor.status, 400);
  assert.equal(employeeCrossUserCursor.body.error?.status, "INVALID_ARGUMENT");
  const invalidEmployeePageSize = await callFunction("getMyLeaveData", employeeToken, { limit: 101 });
  assert.equal(invalidEmployeePageSize.status, 400);
  assert.equal(invalidEmployeePageSize.body.error?.status, "INVALID_ARGUMENT");

  const adminDirectory = resultOf(await callFunction("getAdminDirectory", adminToken));
  assert.ok(adminDirectory.employees.some((item) =>
    item.displayName === "Anna Testowa" &&
    item.availableDays === 24 &&
    item.usedDays === 2 &&
    item.annualLimit === 26
  ), "Admin directory should return the employee profile and matching company balance");
  assert.ok(adminDirectory.managers.some((item) => item.uid === manager.uid),
    "Admin directory should expose all active managers independently of employee pagination");
  const adminDirectoryPageOne = resultOf(await callFunction("getAdminDirectory", adminToken, { limit: 1 }));
  assert.equal(adminDirectoryPageOne.employees.length, 1);
  assert.ok(adminDirectoryPageOne.nextCursor, "Admin directory should return a cursor when more employees exist");
  assert.ok(adminDirectoryPageOne.managers.some((item) => item.uid === manager.uid),
    "Manager selection data must be complete on every directory page");
  const adminDirectoryPageTwo = resultOf(await callFunction("getAdminDirectory", adminToken, {
    limit: 1, cursor: adminDirectoryPageOne.nextCursor
  }));
  assert.equal(adminDirectoryPageTwo.employees.length, 1);
  assert.notEqual(adminDirectoryPageOne.employees[0].uid, adminDirectoryPageTwo.employees[0].uid);
  const adminDirectoryCrossCompanyCursor = await callFunction("getAdminDirectory", adminToken, {
    cursor: outsider.uid
  });
  assert.equal(adminDirectoryCrossCompanyCursor.status, 400);
  assert.equal(adminDirectoryCrossCompanyCursor.body.error?.status, "INVALID_ARGUMENT");
  const invalidAdminDirectoryLimit = await callFunction("getAdminDirectory", adminToken, { limit: 101 });
  assert.equal(invalidAdminDirectoryLimit.status, 400);
  assert.equal(invalidAdminDirectoryLimit.body.error?.status, "INVALID_ARGUMENT");
  assert.ok(adminDirectory.auditLogs.some((item) => item.targetId === submitted.requestId));
  const matchingAudit = adminDirectory.auditLogs.find((item) => item.targetId === submitted.requestId);
  assert.ok(matchingAudit?.id, "Admin audit entry should expose its document ID");
  // Admin data is served through callable Cloud Functions only. Even an admin
  // ID token cannot read business records directly from Firestore.
  assert.equal((await firestoreRequest("GET", `auditLogs/${matchingAudit.id}`, adminToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `employees/${employee.uid}`, adminToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `leaveRequests/${submitted.requestId}`, adminToken)).status, 403);
  assert.equal((await firestoreRequest("GET", `auditLogs/${matchingAudit.id}`, managerToken)).status, 403);

  // Administrative operations are role-gated and remain within the company.
  const managerDirectory = await callFunction("getAdminDirectory", managerToken);
  assert.equal(managerDirectory.status, 403);
  assert.equal(managerDirectory.body.error?.status, "PERMISSION_DENIED");
  const managerDepartmentWrite = await callFunction("saveDepartment", managerToken, { name: "Niedozwolony dział" });
  assert.equal(managerDepartmentWrite.status, 403);

  const savedDepartment = resultOf(await callFunction("saveDepartment", adminToken, { name: "Dział testowy" }));
  assert.equal(savedDepartment.status, "saved");
  const duplicateDepartment = await callFunction("saveDepartment", adminToken, { name: "dział testowy" });
  assert.equal(duplicateDepartment.status, 409);
  assert.equal(duplicateDepartment.body.error?.status, "ALREADY_EXISTS");
  const employeeAssignedToDepartment = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Dział testowy",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(employeeAssignedToDepartment.status, "saved");
  const blockedDepartmentDelete = await callFunction("deleteDepartment", adminToken, { id: savedDepartment.id });
  assert.equal(blockedDepartmentDelete.status, 400);
  assert.equal(blockedDepartmentDelete.body.error?.status, "FAILED_PRECONDITION");
  const missingDepartmentAssignment = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Nieistniejący dział",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  });
  assert.equal(missingDepartmentAssignment.status, 400);
  assert.equal(missingDepartmentAssignment.body.error?.status, "FAILED_PRECONDITION");
  const employeeReturnedToProduction = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(employeeReturnedToProduction.status, "saved");
  const deletedDepartment = resultOf(await callFunction("deleteDepartment", adminToken, { id: savedDepartment.id }));
  assert.equal(deletedDepartment.status, "deleted");

  const holidayTestDate = workdayOffset(240);
  const initialHolidayRevision = await readHolidayRevision("demo-company");
  const savedHoliday = resultOf(await callFunction("saveCompanyHoliday", adminToken, {
    date: holidayTestDate, name: "Dzień testowy"
  }));
  assert.equal(savedHoliday.status, "saved");
  assert.equal(await readHolidayRevision("demo-company"), initialHolidayRevision + 1,
    "Creating a company holiday must advance the revision fence");
  const holidayOnlyLeave = await callFunction("submitLeaveRequest", employee2.idToken, {
    startDate: holidayTestDate, endDate: holidayTestDate, note: "Dzień ustawiony jako święto firmowe"
  });
  assert.equal(holidayOnlyLeave.status, 400);
  assert.equal(holidayOnlyLeave.body.error?.status, "INVALID_ARGUMENT");
  const updatedHoliday = resultOf(await callFunction("saveCompanyHoliday", adminToken, {
    date: holidayTestDate, name: "Zaktualizowany dzień testowy"
  }));
  assert.equal(updatedHoliday.status, "saved");
  assert.equal(await readHolidayRevision("demo-company"), initialHolidayRevision + 2,
    "Updating a company holiday must advance the revision fence");
  const deletedHoliday = resultOf(await callFunction("deleteCompanyHoliday", adminToken, { id: savedHoliday.id }));
  assert.equal(deletedHoliday.status, "deleted");
  assert.equal(await readHolidayRevision("demo-company"), initialHolidayRevision + 3,
    "Deleting a company holiday must advance the revision fence");
  const duplicateHolidayDelete = await callFunction("deleteCompanyHoliday", adminToken, { id: savedHoliday.id });
  assert.equal(duplicateHolidayDelete.status, 404);
  assert.equal(duplicateHolidayDelete.body.error?.status, "NOT_FOUND");
  assert.equal(await readHolidayRevision("demo-company"), initialHolidayRevision + 3,
    "A rejected delete must not advance the revision fence");

  const managerDeactivation = await callFunction("setEmployeeActive", adminToken, {
    uid: manager.uid, active: false
  });
  assert.equal(managerDeactivation.status, 400);
  assert.equal(managerDeactivation.body.error?.status, "FAILED_PRECONDITION");
  const deactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: false
  }));
  assert.equal(deactivated.status, "deactivated");
  // A previously issued ID token must not retain callable or direct Firestore access.
  const staleInactiveCall = await callFunction("getMyLeaveData", employee2.idToken);
  assert.equal(staleInactiveCall.status, 403);
  assert.equal(staleInactiveCall.body.error?.status, "PERMISSION_DENIED");
  assert.equal(
    (await firestoreRequest("GET", `employees/${employee2.uid}`, employee2.idToken)).status,
    403
  );
  const reactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: true
  }));
  assert.equal(reactivated.status, "activated");

  const profileSaved = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(profileSaved.status, "saved");
  const adminPromotion = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager.uid, role: "admin", annualLimit: 26
  });
  assert.equal(adminPromotion.status, 400);
  assert.equal(adminPromotion.body.error?.status, "INVALID_ARGUMENT");

  // A role change must invalidate an already-issued ID token for direct
  // Firestore access, not only for callable Cloud Functions.
  const employeePromotedToManager = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: "", role: "manager", annualLimit: 26
  }));
  assert.equal(employeePromotedToManager.status, "saved");
  assert.equal(
    (await firestoreRequest("GET", `employees/${employee2.uid}`, employee2.idToken)).status,
    403,
    "The old employee token must not read the profile after promotion to manager"
  );
  const staleEmployeeCallable = await callFunction("getMyLeaveData", employee2.idToken);
  assert.equal(staleEmployeeCallable.status, 403);
  assert.equal(staleEmployeeCallable.body.error?.status, "PERMISSION_DENIED");

  const promotedManagerSession = await signIn("pracownik2@leavemanager.test");
  assert.equal(
    (await firestoreRequest("GET", `employees/${employee2.uid}`, promotedManagerSession.idToken)).status,
    200
  );
  const managerDemotedToEmployee = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(managerDemotedToEmployee.status, "saved");
  assert.equal(
    (await firestoreRequest("GET", `employees/${employee2.uid}`, promotedManagerSession.idToken)).status,
    403,
    "The old manager token must not read the profile after demotion to employee"
  );

  // Admin operations must not cross company boundaries, even when a valid Auth UID is supplied.
  const crossCompanyProfileEdit = await callFunction("saveEmployeeProfile", adminToken, {
    uid: outsider.uid, displayName: "Próba przejęcia", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  });
  assert.equal(crossCompanyProfileEdit.status, 403);
  assert.equal(crossCompanyProfileEdit.body.error?.status, "PERMISSION_DENIED");
  const crossCompanyDeactivation = await callFunction("setEmployeeActive", adminToken, {
    uid: outsider.uid, active: false
  });
  assert.equal(crossCompanyDeactivation.status, 403);
  assert.equal(crossCompanyDeactivation.body.error?.status, "PERMISSION_DENIED");

  // Profile edits and account activation share a per-employee lock because
  // Firebase Auth and Firestore cannot be updated in one atomic transaction.
  const employeeAdminLockPath = `employeeAdminLocks/${encodeURIComponent(employee2.uid)}`;
  const heldEmployeeAdminLock = await firestoreRequest("PATCH", employeeAdminLockPath, "owner", {
    fields: {
      token: { stringValue: "emulator-held-lock" },
      lockedAtMs: { integerValue: String(Date.now()) }
    }
  });
  assert.equal(heldEmployeeAdminLock.status, 200);
  const blockedProfileEdit = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Zablokowany", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  });
  assert.equal(blockedProfileEdit.status, 409);
  assert.equal(blockedProfileEdit.body.error?.status, "ABORTED");
  const blockedAccountActivation = await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: false
  });
  assert.equal(blockedAccountActivation.status, 409);
  assert.equal(blockedAccountActivation.body.error?.status, "ABORTED");
  const releasedEmployeeAdminLock = await firestoreRequest("DELETE", employeeAdminLockPath, "owner");
  assert.equal(releasedEmployeeAdminLock.status, 200);

  // Expired leases must be recoverable after a terminated invocation. A future
  // timestamp is also treated as stale rather than blocking the employee forever.
  const expiredEmployeeAdminLock = await firestoreRequest("PATCH", employeeAdminLockPath, "owner", {
    fields: {
      token: { stringValue: "expired-emulator-lock" },
      lockedAtMs: { integerValue: String(Date.now() - 120_001) }
    }
  });
  assert.equal(expiredEmployeeAdminLock.status, 200);
  const staleLockRecovery = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: true
  }));
  assert.equal(staleLockRecovery.status, "unchanged");
  const expiredLockAfterRecovery = await firestoreRequest("GET", employeeAdminLockPath, "owner");
  assert.equal(expiredLockAfterRecovery.status, 404);

  const futureDatedEmployeeAdminLock = await firestoreRequest("PATCH", employeeAdminLockPath, "owner", {
    fields: {
      token: { stringValue: "future-dated-emulator-lock" },
      lockedAtMs: { integerValue: String(Date.now() + 300_000) }
    }
  });
  assert.equal(futureDatedEmployeeAdminLock.status, 200);
  const futureLockRecovery = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: true
  }));
  assert.equal(futureLockRecovery.status, "unchanged");
  const futureLockAfterRecovery = await firestoreRequest("GET", employeeAdminLockPath, "owner");
  assert.equal(futureLockAfterRecovery.status, 404);

  // An employee cannot be reassigned while a request is pending.
  const reassignmentPending = resultOf(await callFunction("submitLeaveRequest", employeeToken, {
    startDate: workdayOffset(270), endDate: nextWorkday(workdayOffset(270)), note: "Wniosek oczekujący przy zmianie kierownika"
  }));
  assert.equal(reassignmentPending.status, "pending");
  // The annual limit must cover both already-used days and all pending requests.
  // Lowering it below that reservation would leave a request impossible to approve.
  const limitBelowPending = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee.uid, displayName: "Anna Testowa", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 3
  });
  assert.equal(limitBelowPending.status, 400);
  assert.equal(limitBelowPending.body.error?.status, "FAILED_PRECONDITION");
  const employeeAfterBlockedLimit = resultOf(await callFunction("getMyLeaveData", employeeToken));
  assert.equal(employeeAfterBlockedLimit.balance.annualLimit, 26);
  assert.equal(employeeAfterBlockedLimit.balance.availableDays, 24);
  assert.equal(employeeAfterBlockedLimit.balance.usedDays, 2);

  // Deactivation must not strand an unresolved request; Auth disabled state
  // is rolled back when the Firestore precondition rejects the operation.
  const blockedPendingDeactivation = await callFunction("setEmployeeActive", adminToken, {
    uid: employee.uid, active: false
  });
  assert.equal(blockedPendingDeactivation.status, 400);
  assert.equal(blockedPendingDeactivation.body.error?.status, "FAILED_PRECONDITION");
  const blockedReassignment = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee.uid, displayName: "Anna Testowa", department: "Produkcja",
    managerUid: manager2.uid, role: "employee", annualLimit: 26
  });
  assert.equal(blockedReassignment.status, 400);
  assert.equal(blockedReassignment.body.error?.status, "FAILED_PRECONDITION");
  const currentManagerPendingQueue = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(currentManagerPendingQueue.requests.some((item) => item.id === reassignmentPending.requestId));
  const otherManagerPendingQueue = resultOf(await callFunction("getPendingLeaveRequests", manager2.idToken));
  assert.ok(!otherManagerPendingQueue.requests.some((item) => item.id === reassignmentPending.requestId));
  const pendingRequestRejected = resultOf(await callFunction("rejectLeaveRequest", managerToken, {
    requestId: reassignmentPending.requestId
  }));
  assert.equal(pendingRequestRejected.status, "rejected");

  // Once pending requests are resolved, reassignment revokes the former
  // manager's direct Firestore access and moves historical visibility.
  const reassigned = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee.uid, displayName: "Anna Testowa", department: "Produkcja",
    managerUid: manager2.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(reassigned.status, "saved");
  assert.equal((await firestoreRequest("GET", "leaveRequests/demo-pending-request", managerToken)).status, 403);
  assert.equal((await firestoreRequest("GET", "leaveRequests/demo-pending-request", manager2.idToken)).status, 200);
  const formerManagerRequests = resultOf(await callFunction("getManagerLeaveRequests", managerToken, { status: "all" }));
  assert.ok(!formerManagerRequests.requests.some((item) => item.id === "demo-pending-request"));
  const newManagerRequests = resultOf(await callFunction("getManagerLeaveRequests", manager2.idToken, { status: "all" }));
  assert.ok(newManagerRequests.requests.some((item) => item.id === "demo-pending-request"));
  const formerManagerPendingQueue = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(!formerManagerPendingQueue.requests.some((item) => item.id === reassignmentPending.requestId));
  const newManagerPendingQueue = resultOf(await callFunction("getPendingLeaveRequests", manager2.idToken));
  assert.ok(!newManagerPendingQueue.requests.some((item) => item.id === reassignmentPending.requestId));
  assert.ok(newManagerRequests.requests.some((item) => item.id === reassignmentPending.requestId));
  // Reassigned employees' historical records must not create empty pages
  // for the former manager. Walk the complete one-item page sequence rather
  // than assuming these three records are the only visible records in the fixture.
  const balanceRaceWinner = balanceRaceRequests.find((item) =>
    employee2AfterBalanceRace.requests.find((request) =>
      request.id === item.body.result.requestId
    )?.status === "approved"
  );
  assert.ok(balanceRaceWinner, "The balance race should leave one approved historical request");
  const visibleHistoricalRequestIds = [
    concurrentWinner.body.result.requestId,
    decisionRaceRequest.requestId,
    balanceRaceWinner.body.result.requestId
  ];
  const formerManagerVisibleIds = [];
  let visiblePage = resultOf(await callFunction("getManagerLeaveRequests", managerToken, {
    status: "all", limit: 1
  }));
  let pageCount = 0;
  while (true) {
    assert.equal(visiblePage.requests.length, 1, "Each non-empty page should contain one visible request");
    const visibleId = visiblePage.requests[0].id;
    assert.ok(!formerManagerVisibleIds.includes(visibleId), "Manager pagination must not repeat a request");
    formerManagerVisibleIds.push(visibleId);
    pageCount += 1;
    assert.ok(pageCount <= 10, "Manager pagination should terminate within the bounded fixture");
    if (!visiblePage.hasMore) {
      assert.equal(visiblePage.nextCursor, null);
      break;
    }
    assert.ok(visiblePage.nextCursor, "A page with more results must provide a cursor");
    const nextPage = resultOf(await callFunction("getManagerLeaveRequests", managerToken, {
      status: "all", limit: 1, cursor: visiblePage.nextCursor
    }));
    visiblePage = nextPage;
  }
  for (const requestId of visibleHistoricalRequestIds) {
    assert.ok(formerManagerVisibleIds.includes(requestId),
      "The former manager should retain historical visibility for employees still assigned to that manager");
  }

  // Moving the last report away must serialize with manager deactivation.
  // Once the manager is inactive, assigning a new report to that manager is rejected.
  const moveLastReport = resultOf(await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager2.uid, role: "employee", annualLimit: 26
  }));
  assert.equal(moveLastReport.status, "saved");
  const managerDeactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: manager.uid, active: false
  }));
  assert.equal(managerDeactivated.status, "deactivated");
  const assignToInactiveManager = await callFunction("saveEmployeeProfile", adminToken, {
    uid: employee2.uid, displayName: "Jan Testowy", department: "Produkcja",
    managerUid: manager.uid, role: "employee", annualLimit: 26
  });
  assert.equal(assignToInactiveManager.status, 400);
  assert.equal(assignToInactiveManager.body.error?.status, "FAILED_PRECONDITION");

  // A disabled employee cannot be reactivated after their assigned manager
  // has also been deactivated, even if the historical assignment remains.
  const employeeDeactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: false
  }));
  assert.equal(employeeDeactivated.status, "deactivated");
  // employee1 was reassigned to manager2 earlier in this scenario;
  // deactivate that report as well before disabling manager2.
  const reassignedEmployeeDeactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: employee.uid, active: false
  }));
  assert.equal(reassignedEmployeeDeactivated.status, "deactivated");
  const secondManagerDeactivated = resultOf(await callFunction("setEmployeeActive", adminToken, {
    uid: manager2.uid, active: false
  }));
  assert.equal(secondManagerDeactivated.status, "deactivated");
  const reactivateWithoutActiveManager = await callFunction("setEmployeeActive", adminToken, {
    uid: employee2.uid, active: true
  });
  assert.equal(reactivateWithoutActiveManager.status, 400);
  assert.equal(reactivateWithoutActiveManager.body.error?.status, "FAILED_PRECONDITION");

  // Callable authorization must also reject a live Auth role whose Firestore
  // profile has drifted. Firestore Emulator's owner token simulates a trusted
  // out-of-band write that can occur during administrative recovery.
  const mismatchedRoleProfile = await firestoreRequest(
    "PATCH",
    `employees/${outsider.uid}?updateMask.fieldPaths=role`,
    "owner",
    { fields: { role: { stringValue: "manager" } } }
  );
  assert.equal(mismatchedRoleProfile.status, 200);
  const mismatchedRoleCallable = await callFunction("getMyLeaveData", outsider.idToken);
  assert.equal(mismatchedRoleCallable.status, 403);
  assert.equal(mismatchedRoleCallable.body.error?.status, "PERMISSION_DENIED");
  const restoredRoleProfile = await firestoreRequest(
    "PATCH",
    `employees/${outsider.uid}?updateMask.fieldPaths=role`,
    "owner",
    { fields: { role: { stringValue: "employee" } } }
  );
  assert.equal(restoredRoleProfile.status, 200);
});
