import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { OrderCard } from "./OrderCard";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderCard />
  </StrictMode>,
);
