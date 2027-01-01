// Which departments and screens there are, and who opens them before a manager changes anything.
// Properties & Settings changes a role's access; the hotel's database keeps those changes.

/** The sign-in roles: the name people see, and the department on the person's staff record. */
export const ROLES = {
  MGT: { name: "Hotel Manager", department: "Management" },
  FD: { name: "Front Desk", department: "Front Desk" },
  RSV: { name: "Reservations", department: "Front Desk" },
  HK: { name: "Housekeeping", department: "Housekeeping" },
  MX: { name: "Maintenance", department: "Maintenance" },
  RT: { name: "Restaurant", department: "Restaurant" },
  FIN: { name: "Finance", department: "Finance" },
  STH: { name: "Store House", department: "Store house" },
  SEC: { name: "Security", department: "Security" },
  IT: { name: "IT Administrator", department: "IT" },
  FLT: { name: "Fleet", department: "Fleet" },
  DRV: { name: "Driver", department: "Fleet" },
  HR: { name: "HR Officer", department: "HR" },
} as const;
export type Role = keyof typeof ROLES;
export const ROLE_CODES = Object.keys(ROLES) as [Role, ...Role[]];

/** What a person may sign off in their own department. */
export const LEVELS = ["Staff", "Supervisor", "Manager"] as const;
export type Level = (typeof LEVELS)[number];

export interface Department {
  name: string;
  /** Every hotel has it. Setup chooses among the others. */
  core?: true;
  /** The roles that open it from the start. Managers open everything, always. */
  roles: readonly Role[];
  screens: readonly string[];
}

export const DEPARTMENTS = {
  "front-office": {
    name: "Front Office",
    roles: ["MGT", "FD", "RSV"],
    screens: [
      "dashboard-mgmt", "reservation-grid", "new-reservation", "group-bookings", "waitlist", "rate-management",
      "reservation-search", "cancellation", "room-types", "rate-calendar", "availability-board", "check-in", "check-out",
      "in-house-guests", "guest-requests", "dnd-log", "arrivals", "departures", "guest-profiles", "room-assignment", "walk-in",
      "folio", "fault-reports", "fo-roster", "fo-handover", "fo-setup",
    ],
  },
  "access-security": {
    name: "Access & Security",
    roles: ["MGT", "FD", "IT", "SEC"],
    screens: [
      "key-card", "pin-management", "key-card-log", "my-store-requests", "room-access", "staff-keys", "door-history",
      "sec-roster", "sec-handover", "sec-setup", "door-lock-settings",
    ],
  },
  housekeeping: {
    name: "Housekeeping",
    roles: ["MGT", "HK"],
    screens: [
      "hk-board", "hk-tasks", "guest-requests", "hk-schedule", "hk-inspection", "fault-reports", "my-store-requests",
      "lost-found", "linen-supplies", "dnd-log", "hk-roster", "hk-handover", "hk-setup",
    ],
  },
  maintenance: {
    name: "Maintenance",
    roles: ["MGT", "MX"],
    screens: [
      "fault-reports", "work-orders", "work-order-detail", "asset-register", "preventive-schedule", "vendor-contacts",
      "mx-permits", "mx-safety", "mx-stores", "generator-diesel", "my-store-requests", "mx-roster", "mx-handover", "mx-setup",
    ],
  },
  "restaurant-pos": {
    name: "Restaurant & POS",
    roles: ["MGT", "RT"],
    screens: [
      "pos-terminal", "kitchen-display", "dining-reservations", "room-service", "my-store-requests", "menu-management",
      "room-charges", "cash-drawer", "rt-roster", "rt-handover", "rt-setup",
    ],
  },
  finance: {
    name: "Finance",
    roles: ["MGT", "FIN"],
    screens: [
      "night-audit", "daily-summary", "city-ledger", "finance-folio", "invoices", "credit-notes", "refund-processing",
      "my-store-requests", "tax-config", "accounts-payable", "accounting-export", "revenue-reports", "fin-roster",
      "fin-handover", "fin-setup",
    ],
  },
  inventory: {
    name: "Store House",
    roles: ["MGT", "STH", "FIN"],
    screens: [
      "store-requests", "products", "suppliers", "purchase-orders", "inv-stores", "generator-diesel", "sth-roster",
      "sth-handover", "sth-setup",
    ],
  },
  hr: {
    name: "HR & Staff",
    core: true,
    roles: ["MGT", "HR"],
    screens: ["staff-directory", "attendance", "user-management", "leave-management", "department-levels", "my-store-requests"],
  },
  communications: {
    name: "Communications",
    core: true,
    roles: ROLE_CODES,
    screens: ["inbox", "announcements"],
  },
  fleet: {
    name: "Fleet",
    roles: ["MGT", "FLT", "DRV"],
    screens: [
      "vehicle-requests", "dispatch-board", "fleet-trips", "vehicle-register", "fuel-log", "my-store-requests",
      "fleet-roster", "fleet-handover", "fleet-setup",
    ],
  },
  reports: {
    name: "Reports & Insights",
    core: true,
    roles: ["MGT", "FIN"],
    screens: [
      "rp-daily", "rp-occupancy", "rp-revenue", "rp-department", "rp-guest", "rp-inventory", "rp-staff", "my-store-requests",
    ],
  },
  "it-system": {
    name: "IT & System",
    core: true,
    roles: ["MGT", "IT"],
    screens: [
      "user-management", "device-management", "it-locks", "backup-restore", "schema-update", "audit-log", "error-log",
      "my-store-requests",
    ],
  },
  "properties-settings": {
    name: "Properties & Settings",
    core: true,
    roles: ["MGT", "IT"],
    screens: [
      "settings-roles", "settings-told", "settings-approvers", "settings-deadlines", "branch-overview", "branch-comparison",
      "sync-status", "my-store-requests", "hotel-config", "settings-sync", "print-settings", "print-templates", "my-preferences",
    ],
  },
} as const satisfies Record<string, Department>;
export type DepartmentId = keyof typeof DEPARTMENTS;
export const DEPARTMENT_IDS = Object.keys(DEPARTMENTS) as [DepartmentId, ...DepartmentId[]];

/** Screens every role opens, unless a manager switches one off for it. */
export const OPEN_TO_ALL: readonly string[] = [
  "my-store-requests", "department-levels", "vehicle-requests", "new-trip", "my-preferences",
];

export const SCREENS: readonly string[] = [
  ...new Set([...DEPARTMENT_IDS.flatMap((id): readonly string[] => DEPARTMENTS[id].screens), ...OPEN_TO_ALL]),
];

/** The department a role cannot do without. None for managers, IT and HR. */
export function homeOf(role: Role): DepartmentId | undefined {
  if (role === "MGT" || role === "IT") return undefined;
  return DEPARTMENT_IDS.find((id) => {
    const department: Department = DEPARTMENTS[id];
    return !department.core && department.roles.includes(role);
  });
}
