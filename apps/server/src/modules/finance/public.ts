// What other departments use of the bills.
export { findAccount, mustBeWithinCredit } from "./accounts.ts";
export { billMoney, extrasOn, moneyOfStays, postedMoney } from "./bill.ts";
export { journalOf, owedOn } from "./days.ts";
export { quoteRate, setRate } from "./corrections.ts";
export { addCharge, addEarlyFee, addFee, postExtras, postNights, priceOf } from "./entries.ts";
export { findFolio, foliosOf, getFolio, groupFolioOf, mustBeOpen, openFolio, payerNameOf, payerOf, type Folio } from "./folios.ts";
export { moveLines } from "./moves.ts";
export { paymentsOn, returnUnspent, takePayment, unspentElsewhere } from "./payments.ts";
export { openRefund, overpaidOn } from "./refunds.ts";
