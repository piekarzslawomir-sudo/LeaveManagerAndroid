import assert from "node:assert/strict";
import test from "node:test";
import { canReceiveNotification, NotificationRecipientState } from "./notificationEligibility";

const activeEmployee: NotificationRecipientState = {
  disabled: false,
  emailVerified: true,
  role: "employee",
  companyId: "demo-company",
  profileExists: true,
  profileActive: true,
  profileRole: "employee",
  profileCompanyId: "demo-company"
};

test("allows an active, verified employee with matching claims and profile", () => {
  assert.equal(canReceiveNotification(activeEmployee), true);
});

test("allows an active, verified manager with matching claims and profile", () => {
  assert.equal(canReceiveNotification({
    ...activeEmployee,
    role: "manager",
    profileRole: "manager"
  }), true);
});

test("rejects disabled or unverified Auth accounts", () => {
  assert.equal(canReceiveNotification({ ...activeEmployee, disabled: true }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, emailVerified: false }), false);
});

test("rejects missing, inactive or mismatched employee profiles", () => {
  assert.equal(canReceiveNotification({ ...activeEmployee, profileExists: false }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, profileActive: false }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, profileCompanyId: "other-company" }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, profileRole: "manager" }), false);
});

test("rejects admin, unknown roles and missing company claims", () => {
  assert.equal(canReceiveNotification({ ...activeEmployee, role: "admin", profileRole: "admin" }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, role: "unknown" }), false);
  assert.equal(canReceiveNotification({ ...activeEmployee, companyId: "" }), false);
});
