import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { DraftSummary } from "./DraftSummary";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DraftSummary />
  </StrictMode>,
);
