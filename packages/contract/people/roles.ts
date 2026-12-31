import { z } from "zod";
import { command } from "../command.ts";
import { DEPARTMENT_IDS } from "./departments.ts";
import { RoleCode, Screen } from "./fields.ts";

const refusals = { NOT_YOURS: 403, ALWAYS_OPEN: 422 } as const;

/** Gives a role a department, or takes it away. */
export const setRoleDepartment = command({
  name: "people.setRoleDepartment",
  screens: ["settings-roles"],
  input: z.strictObject({ role: RoleCode, department: z.enum(DEPARTMENT_IDS), isOpen: z.boolean() }),
  result: z.object({}),
  refusals,
});

/** Closes one screen for a role in every department, or opens it again. */
export const setRoleScreen = command({
  name: "people.setRoleScreen",
  screens: ["settings-roles"],
  input: z.strictObject({ role: RoleCode, screen: Screen, isOpen: z.boolean() }),
  result: z.object({}),
  refusals,
});
