import React from "react";
import { createRoot } from "react-dom/client";
import { Workbench } from "./Workbench.jsx";

const App = new URLSearchParams(location.search).get("variant") === "classic"
  ? React.lazy(async () => {
      await import("./styles.css");
      return {default: (await import("./App.jsx")).App};
    })
  : Workbench;

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <React.Suspense><App /></React.Suspense>
  </React.StrictMode>,
);
