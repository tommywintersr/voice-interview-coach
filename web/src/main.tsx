/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/newsreader/opsz.css";
import "./styles.css";

// No <StrictMode>: its double effect run would dispose (end) a live interview in dev.
const params = new URLSearchParams(location.search);
const root = createRoot(document.getElementById("root")!);
// Dev-only call UI demo (call-ui.md §9). Keep the condition written exactly like this so the
// production build replaces import.meta.env.DEV with false and drops the demo chunk entirely.
if (import.meta.env.DEV && params.get("demo") === "1") {
  import("./views/call/demo/CallDemo.tsx").then(({ default: CallDemo }) => root.render(<CallDemo params={params} />));
} else if (import.meta.env.DEV && params.get("gallery") === "1") {
  import("./dev/UiGallery.tsx").then(({ default: Gallery }) => root.render(<Gallery />));
} else {
  root.render(<App />);
}
