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

describe("canReceiveNotification", () => {
  it("allows an active, verified employee with matching claims and profile", () => {
    expect(canReceiveNotification(activeEmployee)).toBe(true);
  });

  it("allows an active, verified manager with matching claims and profile", () => {
    expect(canReceiveNotification({
      ...activeEmployee,
      role: "manager",
      profileRole: "manager"
    })).toBe(true);
  });

  it("rejects disabled or unverified Auth accounts", () => {
    expect(canReceiveNotification({ ...activeEmployee, disabled: true })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, emailVerified: false })).toBe(false);
  });

  it("rejects missing, inactive or mismatched employee profiles", () => {
    expect(canReceiveNotification({ ...activeEmployee, profileExists: false })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, profileActive: false })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, profileCompanyId: "other-company" })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, profileRole: "manager" })).toBe(false);
  });

  it("rejects admin, unknown roles and missing company claims", () => {
    expect(canReceiveNotification({ ...activeEmployee, role: "admin", profileRole: "admin" })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, role: "unknown" })).toBe(false);
    expect(canReceiveNotification({ ...activeEmployee, companyId: "" })).toBe(false);
  });
});
