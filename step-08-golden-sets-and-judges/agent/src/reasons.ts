import { z } from "zod";

// Why a bill got its verdict, as one word that a program can count. The sentence beside it is for the clerk.
// The program gives every code that comes from the figures. Only the worker reads what the supplier wrote.
export const WORKER_REASONS = ["supplier_credit", "supplier_message", "other"] as const;
export const ReasonCode = z.enum([
  "agrees",
  "price_differs",
  "quantity_differs",
  "total_wrong",
  "not_on_order",
  "duplicate",
  "no_order_number",
  "order_not_found",
  "no_receipt",
  ...WORKER_REASONS,
  // No verdict that could be used, so nobody knows the reason yet.
  "held_back",
]);
export type ReasonCode = z.infer<typeof ReasonCode>;
export type WorkerReason = (typeof WORKER_REASONS)[number];
