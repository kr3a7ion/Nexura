import { approve, askAgain, decline, setApprovers } from "./approvals/approvals.ts";
import type { Command } from "./command.ts";
import { changeAccount, openAccount, receiveOnAccount, recordWithheld, takeBackWithheld } from "./finance/accounts.ts";
import { billCompany, issueInvoice, moveCharges, postCharge, postLateCharge, takePayment } from "./finance/bills.ts";
import { closeDay } from "./finance/days.ts";
import { askRefund, giveDiscount, markRefundPaid, voidCharge, writeOff } from "./finance/corrections.ts";
import { creditInvoice } from "./finance/invoices.ts";
import { exportJournal, setAccountCode } from "./finance/journal.ts";
import { addStayNote, checkIn, checkOut, extendStay, leaveEarly, moveRoom, setLateCheckout, walkIn } from "./frontOffice/stays.ts";
import { addRequest, dropRequest, finishRequest, noteNoAnswer, takeRequest } from "./guestRequests/requests.ts";
import { addGuest, addGuestNote, mergeGuests, showIdNumber, updateGuest } from "./guests/guests.ts";
import { assignRooms, cleanAgain, finishCleaning, inspectRoom, requestRush, startCleaning } from "./housekeeping/cleaning.ts";
import {
  askToEnter, cancelEntry, enterInDanger, goIn, recordEntry, recordWelfareCheck, reviewEntry, setDoNotDisturb,
} from "./housekeeping/doNotDisturb.ts";
import { confirmFoundItem, declineFoundItem, logFoundItem, moveFoundItem, returnFoundItem, sendFoundItem, setFoundItemValue, throwAwayFoundItem } from "./housekeeping/lostFound.ts";
import { backUpNow, confirmRescueCode, makeRescueCode, setBackupFolder } from "./it/backups.ts";
import { confirmClock } from "./it/clock.ts";
import { registerDevice, removeDevice } from "./it/devices.ts";
import {
  blockScreen, createUser, markLeft, removeNewUser, resetPassword, setLevel, setRole, unlockUsername,
} from "./people/accounts.ts";
import { setRoleDepartment, setRoleScreen } from "./people/roles.ts";
import { changePassword, makeResetCode, signIn, signOut, useResetCode } from "./people/signIn.ts";
import { closeRoom, reopenRoom } from "./property/closures.ts";
import {
  addRatePlan, changeRatePlan, removeRatePlan, setNightPrices, setNightRules, setRatePlanPrice,
} from "./property/rates.ts";
import { addRooms, addRoomType, changeRoomType, removeRoom, removeRoomType, setRoomTypePrice } from "./property/roomTypes.ts";
import { setTax } from "./property/tax.ts";
import {
  assignRoom, cancelBooking, changeBooking, changeDates, changeRate, createBooking, markNoShow, swapRooms,
} from "./reservations/bookings.ts";
import { cancelGroup, changeGroup, changeGroupRooms, holdGroup, pickUpGroupRoom, releaseGroup } from "./reservations/groups.ts";
import {
  addToWaitlist, bookFromWaitlist, changeWaitlistEntry, endOffer, moveOnWaitlist, noteWaitlistCall, offerRoom, removeFromWaitlist,
} from "./reservations/waitlist.ts";
import { showCode } from "./security/keys.ts";
import { setBookingPolicy, setExtras, setHotelDetails, setLaundryPrices } from "./settings/hotel.ts";
import { setHotelName } from "./settings/setHotelName.ts";
import {
  askToSign, cancelSigning, makePairCode, pairTablet, reportShown, setDeskSigning, showCard, signOnScreen, submitSignature, unpairTablet,
} from "./signature/signing.ts";
import { restore } from "./setup/restore.ts";
import { createOwner, finish, setBusinessDate, setDepartments, setRooms } from "./setup/setup.ts";

/** Every command there is. The server does not start unless it can carry out each one. */
export const commands: readonly Command[] = [
  createOwner, restore, setBusinessDate, setRooms, setDepartments, finish,
  signIn, signOut, changePassword, useResetCode, makeResetCode,
  createUser, removeNewUser, resetPassword, unlockUsername, setRole, setLevel, blockScreen, markLeft,
  setRoleDepartment, setRoleScreen,
  registerDevice, removeDevice, confirmClock, setBackupFolder, backUpNow, makeRescueCode, confirmRescueCode,
  setHotelName, setHotelDetails, setBookingPolicy, setExtras, setLaundryPrices,
  addRoomType, changeRoomType, setRoomTypePrice, removeRoomType, addRooms, removeRoom,
  addRatePlan, changeRatePlan, setRatePlanPrice, removeRatePlan, setNightPrices, setNightRules,
  closeRoom, reopenRoom, setTax,
  createBooking, changeBooking, changeDates, changeRate, assignRoom, swapRooms, cancelBooking, markNoShow,
  holdGroup, changeGroup, changeGroupRooms, pickUpGroupRoom, releaseGroup, cancelGroup,
  addToWaitlist, changeWaitlistEntry, moveOnWaitlist, noteWaitlistCall, removeFromWaitlist, offerRoom, endOffer, bookFromWaitlist,
  checkIn, walkIn, checkOut, leaveEarly, extendStay, moveRoom, setLateCheckout, addStayNote, showCode,
  addRequest, takeRequest, finishRequest, noteNoAnswer, dropRequest,
  logFoundItem, moveFoundItem, returnFoundItem, sendFoundItem, throwAwayFoundItem, setFoundItemValue, confirmFoundItem, declineFoundItem,
  assignRooms, startCleaning, finishCleaning, inspectRoom, cleanAgain, requestRush,
  setDoNotDisturb, recordWelfareCheck, askToEnter, enterInDanger, goIn, recordEntry, cancelEntry, reviewEntry,
  setDeskSigning, makePairCode, pairTablet, unpairTablet, askToSign, cancelSigning, reportShown, submitSignature, signOnScreen, showCard,
  postCharge, postLateCharge, takePayment, moveCharges, billCompany, issueInvoice, openAccount, changeAccount, receiveOnAccount, recordWithheld, takeBackWithheld,
  giveDiscount, voidCharge, writeOff, askRefund, markRefundPaid, creditInvoice, closeDay, setAccountCode, exportJournal,
  approve, decline, askAgain, setApprovers,
  addGuest, updateGuest, addGuestNote, mergeGuests, showIdNumber,
];
