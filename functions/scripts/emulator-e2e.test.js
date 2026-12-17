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

test("Firebase emulator end-to-end employee, manager and admin workflow", async () => {
  const [employee, employee2, manager, admin, outsider] = await Promise.all([
    signIn("pracownik1@leavemanager.test"),
    signIn("pracownik2@leavemanager.test"),
    signIn("manager@leavemanager.test"),
    signIn("admin@leavemanager.test"),
    signIn("pracownik-inna-firma@leavemanager.test")
  ]);
  const employeeToken = employee.idToken;
  const managerToken = manager.idToken;
  const adminToken = admin.idToken;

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
  assert.equal((await firestoreRequest("PATCH", `leaveBalances/${employee.uid}?updateMask.fieldPaths=availableDays`, employeeToken, {
    fields: { availableDays: { integerValue: "999" } }
  })).status, 403);
  assert.equal((await firestoreRequest("PATCH", "leaveRequests/demo-pending-request?updateMask.fieldPaths=status", employeeToken, {
    fields: { status: { stringValue: "approved" } }
  })).status, 403);

  const employeeData = resultOf(await callFunction("getMyLeaveData", employeeToken));
  assert.equal(employeeData.role, "employee");
  assert.equal(employeeData.balance.availableDays, 26);
  assert.equal(employeeData.employee.displayName, "Anna Testowa");

  const managerQueueBefore = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(managerQueueBefore.requests.some((item) => item.id === "demo-pending-request"));

  const outsiderQueue = await callFunction("getPendingLeaveRequests", outsider.idToken);
  assert.equal(outsiderQueue.status, 403);
  assert.equal(outsiderQueue.body.error?.status, "PERMISSION_DENIED");

  const forbiddenQueue = await callFunction("getPendingLeaveRequests", employeeToken);
  assert.equal(forbiddenQueue.status, 403);
  assert.equal(forbiddenQueue.body.error?.status, "PERMISSION_DENIED");

  const submitted = resultOf(await callFunction("submitLeaveRequest", employeeToken, {
    startDate: "2027-01-18",
    endDate: "2027-01-19",
    note: "Test integracyjny emulatora"
  }));
  assert.equal(submitted.status, "pending");
  assert.equal(submitted.workingDays, 2);
  assert.ok(submitted.requestId);

  const managerQueueAfter = resultOf(await callFunction("getPendingLeaveRequests", managerToken));
  assert.ok(managerQueueAfter.requests.some((item) => item.id === submitted.requestId));

  const approved = resultOf(await callFunction("approveLeaveRequest", managerToken, {
    requestId: submitted.requestId
  }));
  assert.equal(approved.status, "approved");

  const doubleApproval = await callFunction("approveLeaveRequest", managerToken, {
    requestId: submitted.requestId
  });
  assert.equal(doubleApproval.status, 400);
  assert.equal(doubleApproval.body.error?.status, "FAILED_PRECONDITION");

  // An approved date range cannot be requested again.
  const overlapping = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: "2027-01-19",
    endDate: "2027-01-20",
    note: "Test nakładania terminów"
  });
  assert.equal(overlapping.status, 400);
  assert.equal(overlapping.body.error?.status, "ALREADY_EXISTS");

  // A request requiring 25 working days must fail after the balance falls to 24.
  const insufficientBalance = await callFunction("submitLeaveRequest", employeeToken, {
    startDate: "2027-02-01",
    endDate: "2027-03-05",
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

  const adminDirectory = resultOf(await callFunction("getAdminDirectory", adminToken));
  assert.ok(adminDirectory.employees.some((item) => item.displayName === "Anna Testowa"));
  assert.ok(adminDirectory.auditLogs.some((item) => item.targetId === submitted.requestId));
  const matchingAudit = adminDirectory.auditLogs.find((item) => item.targetId === submitted.requestId);
  assert.ok(matchingAudit?.id, "Admin audit entry should expose its document ID");
  assert.equal((await firestoreRequest("GET", `auditLogs/${matchingAudit.id}`, adminToken)).status, 200);
  assert.equal((await firestoreRequest("GET", `auditLogs/${matchingAudit.id}`, managerToken)).status, 403);
});
