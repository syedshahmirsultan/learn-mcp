import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/theme.css";
import { AnswerTable } from "./AnswerTable";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AnswerTable />
  </StrictMode>,
);
