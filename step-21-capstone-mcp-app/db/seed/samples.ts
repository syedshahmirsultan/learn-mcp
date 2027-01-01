/**
 * TWO MADE-UP COMPANIES. No real shop, person or phone number.
 *
 * They overlap on purpose: both sell "Hand soap, 100 g" and "Ball pens", and
 * both have an order PO-1001. So a mistake that mixes the companies shows up
 * as a wrong number, not only as a strange name.
 *
 * `daysAgo` and `inDays` count from the day it is loaded, so the samples never
 * look old. Used by scripts/seed.ts and by the tests.
 */
export interface Sample {
  /** The company ID that `npm run db:seed` gives it in the development database. */
  orgId: string;
  name: string;
  settings: { currency: string; timeZone: string };
  suppliers: { name: string; phone: string; visitDay?: number; leadDays?: number; notes?: string }[];
  /** The supplier is an index in `suppliers`. `count` is the first stock count. */
  products: { name: string; size?: string; category: string; unit: string; reorderPoint?: number; code?: string; supplier: number; cost: number; pack?: number; count: number; countedDaysAgo: number }[];
  /** After the first counts. The product is an index in `products`. */
  movements: { product: number; quantity: number; reason: "received" | "issued" | "damaged"; daysAgo: number; note?: string }[];
  /** From PO-1001 on. `received` belongs to a placed order. */
  orders: {
    supplier: number;
    status: "draft" | "placed" | "cancelled";
    daysAgo: number;
    inDays?: number;
    notes?: string;
    lines: { product: number; quantity: number; received?: number }[];
  }[];
}

export const SAMPLES = {
  grocery: {
    orgId: "sample-gulshan-grocery",
    name: "Gulshan Grocery (sample)",
    settings: { currency: "PKR", timeZone: "Asia/Karachi" },
    suppliers: [
      { name: "Noor Distributors", phone: "000-1000001", visitDay: 2, leadDays: 1, notes: "Soap, shampoo and cleaning. Phone before 5 pm for the next day." },
      { name: "Chaman Foods", phone: "000-1000002", visitDay: 5, leadDays: 2, notes: "Tea, oil and biscuits." },
      { name: "Madina Grain House", phone: "000-1000003", leadDays: 3 },
    ],
    products: [
      { name: "Hand soap", size: "100 g", category: "Personal care", unit: "piece", reorderPoint: 24, supplier: 0, cost: 95, pack: 12, count: 60, countedDaysAgo: 12 },
      { name: "Shampoo", size: "200 ml", category: "Personal care", unit: "bottle", reorderPoint: 10, supplier: 0, cost: 320, pack: 6, count: 18, countedDaysAgo: 12 },
      { name: "Ironing spray", size: "500 ml", category: "Household", unit: "bottle", reorderPoint: 6, supplier: 0, cost: 410, count: 7, countedDaysAgo: 12 },
      { name: "Dish soap", size: "750 ml", category: "Household", unit: "bottle", reorderPoint: 8, supplier: 0, cost: 265, count: 20, countedDaysAgo: 12 },
      { name: "Black tea", size: "450 g", category: "Groceries", unit: "packet", reorderPoint: 12, code: "TEA-450", supplier: 1, cost: 780, count: 30, countedDaysAgo: 5 },
      { name: "Cooking oil", size: "1 l", category: "Groceries", unit: "packet", reorderPoint: 20, supplier: 1, cost: 545, pack: 5, count: 45, countedDaysAgo: 5 },
      { name: "Glucose biscuits", size: "Family pack", category: "Groceries", unit: "packet", reorderPoint: 15, supplier: 1, cost: 110, pack: 24, count: 40, countedDaysAgo: 5 },
      { name: "Basmati rice", category: "Groceries", unit: "kg", reorderPoint: 25, supplier: 2, cost: 340, count: 62.5, countedDaysAgo: 5 },
      { name: "Ball pens", category: "Stationery", unit: "piece", supplier: 0, cost: 25, count: 14, countedDaysAgo: 12 },
    ],
    movements: [
      { product: 0, quantity: 41, reason: "issued", daysAgo: 4 },
      { product: 2, quantity: 7, reason: "issued", daysAgo: 3, note: "Sold out" },
      { product: 3, quantity: 2, reason: "damaged", daysAgo: 6, note: "Leaking" },
      { product: 4, quantity: 9, reason: "issued", daysAgo: 2 },
      { product: 5, quantity: 27, reason: "issued", daysAgo: 1 },
      { product: 7, quantity: 18.5, reason: "issued", daysAgo: 1 },
    ],
    orders: [
      { supplier: 0, status: "placed", daysAgo: 9, inDays: -8, lines: [{ product: 1, quantity: 12, received: 12 }] },
      { supplier: 1, status: "placed", daysAgo: 4, inDays: -2, notes: "The rest of the oil comes later", lines: [{ product: 5, quantity: 25, received: 10 }, { product: 6, quantity: 24, received: 24 }] },
      { supplier: 0, status: "draft", daysAgo: 1, lines: [{ product: 2, quantity: 12 }, { product: 0, quantity: 48 }] },
      { supplier: 2, status: "cancelled", daysAgo: 7, lines: [{ product: 7, quantity: 50 }] },
    ],
  },
  stationery: {
    orgId: "sample-anarkali-stationers",
    name: "Anarkali Stationers (sample)",
    settings: { currency: "AED", timeZone: "Asia/Dubai" },
    suppliers: [
      { name: "Paper Point Trading", phone: "000-2000001", visitDay: 1, leadDays: 2, notes: "Paper and notebooks." },
      { name: "Falcon Office Supply", phone: "000-2000002", visitDay: 4, leadDays: 5 },
    ],
    products: [
      { name: "A4 copy paper", size: "500 sheets", category: "Paper", unit: "ream", reorderPoint: 40, code: "PAP-A4", supplier: 0, cost: 14.5, pack: 5, count: 130, countedDaysAgo: 8 },
      { name: "Spiral notebook", size: "A5", category: "Paper", unit: "piece", reorderPoint: 30, supplier: 0, cost: 4.25, count: 85, countedDaysAgo: 8 },
      { name: "Ball pens", category: "Writing", unit: "piece", reorderPoint: 100, supplier: 1, cost: 0.9, pack: 50, count: 430, countedDaysAgo: 3 },
      { name: "Whiteboard marker", size: "Blue", category: "Writing", unit: "piece", reorderPoint: 20, supplier: 1, cost: 2.75, pack: 10, count: 26, countedDaysAgo: 3 },
      { name: "Stapler", category: "Desk", unit: "piece", reorderPoint: 5, supplier: 1, cost: 18, count: 9, countedDaysAgo: 3 },
      { name: "Hand soap", size: "100 g", category: "Shop use", unit: "piece", supplier: 1, cost: 1.75, count: 3, countedDaysAgo: 3 },
    ],
    movements: [
      { product: 0, quantity: 96, reason: "issued", daysAgo: 2 },
      { product: 3, quantity: 11, reason: "issued", daysAgo: 1 },
      { product: 1, quantity: 4, reason: "damaged", daysAgo: 5, note: "Wet box" },
    ],
    orders: [
      { supplier: 0, status: "placed", daysAgo: 1, inDays: 1, lines: [{ product: 0, quantity: 100 }] },
      { supplier: 1, status: "draft", daysAgo: 0, lines: [{ product: 3, quantity: 30 }] },
    ],
  },
} as const satisfies Record<string, Sample>;

export type SampleName = keyof typeof SAMPLES;
