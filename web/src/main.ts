import "./shared/ui/tokens.css";
import "./pages/map/map-loading.css";
import { openMapCatalog } from "./pages/map/open-map-catalog";

const root = document.getElementById("root")!;
root.querySelector(".map-loading")!.textContent = "地図を読み込んでいます…";
void Promise.all([import("./app/app"), import("./app/map-screen")])
  .then(async ([app, screen]) => {
    await app.prepareRecords();
    app.startScreens(root, "map", screen.default);
  })
  .catch(openMapCatalog);
