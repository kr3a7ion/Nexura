import { z } from "zod";
import { command } from "../command.ts";
import { Email, Phone, TaxNumber } from "../contact.ts";
import { Id } from "../property/fields.ts";
import { PAGE, pageOf, read } from "../read.ts";
import { BOOKING_SCREENS } from "../reservations/fields.ts";

const Text = z.string().trim().max(200).default("");

/** What the desk writes down about a guest. ID numbers come with check-in, once they can be encrypted (section 9.4). */
export const GuestContact = z.strictObject({
  name: z.string().trim().min(1, "Enter the guest's name.").max(120),
  phone: Phone,
  email: Email,
  nationality: Text,
  address: Text,
  company: Text,
  companyAddress: Text,
  companyTin: TaxNumber,
}).refine(({ phone, email }) => phone !== "" || email !== "", { path: ["phone"], message: "Enter a phone number or an email." });
export type GuestContact = z.output<typeof GuestContact>;

export const TIERS = ["", "Gold", "Platinum"] as const;

const GuestCare = z.strictObject({
  tier: z.enum(TIERS).default(""),
  isVip: z.boolean().default(false),
  /** Room for several, since joining two profiles keeps both. */
  allergy: z.string().trim().max(1000).default(""),
});

export const addGuest = command({
  name: "guests.addGuest",
  screens: ["guest-profiles"],
  input: z.strictObject({ contact: GuestContact, care: GuestCare }),
  result: z.object({ guestId: z.string(), number: z.string() }),
  /** `details.guestId` is the profile there is. */
  refusals: { ALREADY_THERE: 409 },
});

export const updateGuest = command({
  name: "guests.updateGuest",
  screens: ["guest-profiles"],
  input: z.strictObject({ guestId: Id, version: z.int().positive(), contact: GuestContact, care: GuestCare }),
  result: z.object({ version: z.int() }),
  refusals: { NO_SUCH_GUEST: 404, CHANGED: 409 },
});

export const addGuestNote = command({
  name: "guests.addGuestNote",
  screens: ["guest-profiles"],
  input: z.strictObject({ guestId: Id, text: z.string().trim().min(1, "Write the note first.").max(500) }),
  result: z.object({}),
  refusals: { NO_SUCH_GUEST: 404 },
});

/** Joins a second profile of the same person into the one that is kept, whose own details win. The second is then gone. */
export const mergeGuests = command({
  name: "guests.mergeGuests",
  screens: ["guest-profiles"],
  input: z.strictObject({
    keepId: Id, dropId: Id,
    reason: z.string().trim().min(3, "Say why they are the same person.").max(200),
  }).refine(({ keepId, dropId }) => keepId !== dropId, { path: ["dropId"], message: "Choose two different profiles." }),
  result: z.object({ version: z.int() }),
  refusals: { NO_SUCH_GUEST: 404 },
});

/** By name, phone, email or number. Everyone, when the text is empty. */
export const guests = read({
  name: "guests.guests",
  screens: BOOKING_SCREENS,
  query: PAGE.extend({ text: z.string().max(80).default(""), after: z.string().max(200).default("") }),
  result: pageOf(z.object({
    id: z.string(), number: z.string(), name: z.string(), phone: z.string(), email: z.string(),
    tier: z.enum(TIERS), isVip: z.boolean(), bookings: z.int(),
  })),
});

export const guest = read({
  name: "guests.guest",
  screens: BOOKING_SCREENS,
  query: z.object({ guestId: Id }),
  result: z.object({
    /** Null when it was joined into another. */
    guest: z.object({
      id: z.string(), number: z.string(), version: z.int(),
      name: z.string(), phone: z.string(), email: z.string(), nationality: z.string(), address: z.string(),
      company: z.string(), companyAddress: z.string(), companyTin: z.string(),
      tier: z.enum(TIERS), isVip: z.boolean(), allergy: z.string(),
      notes: z.array(z.object({ text: z.string(), by: z.string(), at: z.int() })),
      bookings: z.array(z.object({ id: z.string(), number: z.string(), status: z.string(), arrival: z.string(), departure: z.string() })),
    }).nullable(),
  }),
});
