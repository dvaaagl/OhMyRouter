import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { AccountPage } from "./page";
import "./account.css";

const root = document.getElementById("root");

if (root === null) {
  throw new Error("Account root element is missing");
}

createRoot(root).render(
  <StrictMode>
    <AccountPage />
  </StrictMode>,
);
