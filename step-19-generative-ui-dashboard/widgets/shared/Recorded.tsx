import type { ReactNode } from "react";
import { count, money } from "./format";
import type { SavedOrder } from "./use-confirmed-call";

/** An order that was just saved, with the prices the server used. */
export const Recorded = ({ order, children }: { order: SavedOrder; children?: ReactNode }) => (
  <div className="form">
    <p>
      <strong>Order {order.order_no} recorded</strong> for {order.customer} on {order.order_date}, total <strong>{money.format(order.total)}</strong>.
    </p>
    <ul className="w-muted">
      {order.lines.map((l) => (
        <li key={l.product}>
          {count.format(l.quantity)} × {l.product} at {money.format(l.unit_price)}
        </li>
      ))}
    </ul>
    {children}
  </div>
);
