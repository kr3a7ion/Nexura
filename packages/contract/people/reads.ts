import { z } from "zod";
import { NOTHING, PAGE, pageOf, read } from "../read.ts";
import { DEPARTMENT_IDS, LEVELS } from "./departments.ts";
import { PersonId, RoleCode } from "./fields.ts";

/** Who am I, and what may I open? */
export const me = read({
  name: "people.me",
  screens: "self",
  query: NOTHING,
  result: z.object({
    personId: PersonId,
    name: z.string(),
    username: z.string(),
    role: RoleCode,
    level: z.enum(LEVELS),
    department: z.string(),
    /** True until they choose their own password. Nothing is open before that. */
    mustChange: z.boolean(),
    /** Has the reset code. */
    isOwner: z.boolean(),
    departments: z.array(z.enum(DEPARTMENT_IDS)),
    screens: z.array(z.string()),
    /** The registered device this is. Null for any other browser. */
    device: z.object({ id: z.string(), name: z.string() }).nullable(),
  }),
});

export const StaffMember = z.object({
  personId: PersonId,
  name: z.string(),
  jobTitle: z.string(),
  department: z.string(),
  level: z.enum(LEVELS),
  /** The last day of someone who left. */
  leftOn: z.string().nullable(),
  blockedScreens: z.array(z.string()),
  /** Left out for a reader who only sees their own department. Null for a person with no sign-in. */
  account: z.object({
    username: z.string(),
    role: RoleCode,
    status: z.enum(["Waiting for first sign-in", "Active", "Closed"]),
    /** When the last lock on the username ends, in milliseconds since 1970. */
    lockedUntil: z.int().nullable(),
  }).nullable().optional(),
});

/** Everyone, for those who open Staff or Staff accounts. Their own department, for its manager. Refused to anyone else. */
export const staff = read({
  name: "people.staff",
  screens: ["staff-directory", "user-management", "department-levels"],
  query: PAGE,
  result: pageOf(StaffMember),
});

export const roles = read({
  name: "people.roles",
  screens: ["settings-roles", "user-management", "staff-directory"],
  query: NOTHING,
  result: z.object({
    /** The departments this hotel has. */
    departmentsOn: z.array(z.enum(DEPARTMENT_IDS)),
    roles: z.array(z.object({
      role: RoleCode,
      /** Those it opens, also while the hotel has one switched off. */
      departments: z.array(z.enum(DEPARTMENT_IDS)),
      /** Screens closed for it, wherever they are. */
      closedScreens: z.array(z.string()),
    })),
  }),
});
