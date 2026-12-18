export type NotificationRecipientState = {
  disabled: boolean;
  emailVerified: boolean;
  role: unknown;
  companyId: unknown;
  profileExists: boolean;
  profileActive: unknown;
  profileRole: unknown;
  profileCompanyId: unknown;
};

/**
 * Notifications are only for verified, enabled employee/manager accounts
 * whose live profile still agrees with their current Auth claims.
 */
export function canReceiveNotification(state: NotificationRecipientState): boolean {
  const role = typeof state.role === "string" ? state.role : "";
  const companyId = typeof state.companyId === "string" ? state.companyId : "";
  return !state.disabled &&
    state.emailVerified &&
    (role === "employee" || role === "manager") &&
    companyId.length > 0 &&
    state.profileExists &&
    state.profileActive === true &&
    state.profileRole === role &&
    state.profileCompanyId === companyId;
}
