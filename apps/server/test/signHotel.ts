import { saveJobs } from "../src/runner/changes.ts";
import { endSigning } from "../src/modules/signature/endSigning.ts";
import { Browser, OWNER } from "./hotel.ts";
import { openForStays } from "./stayHotel.ts";
import { currentEpoch } from "./testServer.ts";

export const PATH = "M10 20L30 40L50 60L70 80";

/** The hotel of the stay tests, with a registered desk, and a tablet paired with it. */
export async function openForSigning() {
  const hotel = await openForStays();
  const { server, hire, arriving, walkingIn } = hotel;
  const { db } = server;
  const { username, password } = await hire("FD", "amaka");

  /** A computer that IT registered, with the front desk signed in on it. */
  async function addDesk(name: string) {
    const desk = new Browser(server);
    await desk.signIn(OWNER.username, OWNER.password);
    const { deviceId } = await desk.do("it.registerDevice", { name });
    await desk.signIn(username, password);
    return { desk, deskId: deviceId as string };
  }
  const makeCode = async (deskId: string) => (await hotel.owner.do("signature.makePairCode", { deskId })).code as string;
  async function pair(deskId: string, tablet = new Browser(server)) {
    await tablet.do("signature.pairTablet", { code: await makeCode(deskId) });
    return tablet;
  }

  const { desk, deskId } = await addDesk("Reception 1");
  const tablet = await pair(deskId);

  /** What the Check-in form sends to have its card signed. */
  const cardFor = (form: ReturnType<typeof arriving>, on = "tablet") => {
    const { bookingId, guest, idCard, adults, children, roomId, totalKobo } = form;
    return { on, stay: { bookingId }, guest, idCard, adults, children, roomId, totalKobo };
  };
  const walkInCardFor = (form: ReturnType<typeof walkingIn>, on = "tablet") => {
    const { ratePlanId, nights, extras, guest, idCard, adults, roomId, totalKobo } = form;
    return { on, stay: { ratePlanId, nights, extras }, guest, idCard, adults, roomId, totalKobo };
  };
  const shown = async (device = tablet) => (await device.read("signature/tablet")).body.request as { id: string; card: string; cardHash: string } | null;
  const atDeskNow = async (computer = desk) => (await computer.read("signature/desk")).body;
  /** The guest signs what the tablet shows. */
  async function sign(device = tablet) {
    const { id: requestId, cardHash } = (await shown(device))!;
    return (await device.do("signature.submitSignature", { requestId, cardHash, drawing: PATH })).signatureId as string;
  }
  /** What the server does every half minute. */
  const tick = () => endSigning.run({}, {
    db, now: Date.now(), save: (work) => saveJobs(db, { id: currentEpoch(db), mark: () => {} }, () => {})("endSigning", Date.now(), work),
  });
  return { ...hotel, db, desk, deskId, tablet, addDesk, makeCode, pair, cardFor, walkInCardFor, shown, atDeskNow, sign, tick };
}
