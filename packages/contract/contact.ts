import { z } from "zod";

const optional = (pattern: RegExp, message: string) =>
  z.string().trim().max(80).refine((text) => text === "" || pattern.test(text), message).default("");

/** Each may be left empty. */
export const Phone = optional(/^(?=(?:\D*\d){7})[+\d][\d\s()-]*$/, "Enter a phone number like 0803 123 4567, or leave it empty.");
export const Email = optional(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email like name@mail.com, or leave it empty.");
export const TaxNumber = optional(/^\d[\d\s-]{7,16}$/, "Enter the tax number as digits, like 12345678-0001, or leave it empty.");
export const BankAccountNumber = optional(/^\d{10}$/, "Enter the 10-digit bank account number, or leave it empty.");
