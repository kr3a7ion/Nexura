import type { Command } from "./command.ts";
import { registerDevice, removeDevice } from "./it/devices.ts";
import {
  blockScreen, createUser, markLeft, removeNewUser, resetPassword, setLevel, setRole, unlockUsername,
} from "./people/accounts.ts";
import { setRoleDepartment, setRoleScreen } from "./people/roles.ts";
import { changePassword, makeResetCode, signIn, signOut, useResetCode } from "./people/signIn.ts";
import { setHotelName } from "./settings/setHotelName.ts";
import { createOwner, finish, setDepartments } from "./setup/setup.ts";

/** Every command there is. The server does not start unless it can carry out each one. */
export const commands: readonly Command[] = [
  createOwner, setDepartments, finish,
  signIn, signOut, changePassword, useResetCode, makeResetCode,
  createUser, removeNewUser, resetPassword, unlockUsername, setRole, setLevel, blockScreen, markLeft,
  setRoleDepartment, setRoleScreen,
  registerDevice, removeDevice,
  setHotelName,
];
