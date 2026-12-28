import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import "./orders-table.css";
import { OrdersTable } from "./OrdersTable";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
