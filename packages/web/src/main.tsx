import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App.js";
import "./theme.css";
import { applyTheme, storedTheme } from "./lib/theme.js";

// Before the first paint, so the page never flashes the wrong theme.
applyTheme(storedTheme());

// A page brought back whole from the browser's back-forward cache is
// a snapshot: whatever record was on it shows again without a single
// request, so without asking whether anyone is still signed in. That
// matters most on a device handed to a client as a kiosk, which signs
// the worker out — the back button would otherwise show them the page
// the worker left. Load it properly instead; a signed-out browser gets
// the sign-in page.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    document.documentElement.style.visibility = "hidden";
    window.location.reload();
  }
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);
