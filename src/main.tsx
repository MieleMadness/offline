import React from "react";
import ReactDOM from "react-dom/client";
import {recoverInterruptedRestores} from "./recovery-stage";
import SocialApp from "./SocialApp";


const root = document.getElementById("root");
if (!root) throw new Error("Offline application root is missing.");

// Storage may be blocked. Keep the normal library and recovery controls available.
void recoverInterruptedRestores().catch(() => {}).then(() => ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <SocialApp />
  </React.StrictMode>,
));
