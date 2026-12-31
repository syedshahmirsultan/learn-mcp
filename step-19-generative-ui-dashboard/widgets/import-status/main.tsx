import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { ImportStatus } from "./ImportStatus";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ImportStatus />
  </StrictMode>,
);
