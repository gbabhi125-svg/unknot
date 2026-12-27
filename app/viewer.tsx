// The page that `tracelens open` and `tracelens html` show. Built into one file by `npm run viewer`.
import { createRoot } from "react-dom/client";
import "./viewer.css";
import Stage from "./stage";

createRoot(document.getElementById("root")!).render(<Stage>{null}</Stage>);
