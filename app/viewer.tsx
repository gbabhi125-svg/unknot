// The page that `unknot open` and `unknot html` show. Built into one file by `npm run viewer`.
import { createRoot } from "react-dom/client";
import "./viewer.css";
import Stage from "./stage";

createRoot(document.getElementById("root")!).render(<Stage>{null}</Stage>);
