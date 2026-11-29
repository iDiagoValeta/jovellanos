import type { Go } from "../router";
import type { Composer } from "./composer";
import type { Panel } from "./panel";
import type { Sidebar } from "./sidebar";

/** Shell services the views use. Filled in once by main.ts before the first route renders. */
export interface App {
  composer: Composer;
  panel: Panel;
  sidebar: Sidebar;
  go: Go;
}

export const app = {} as App;
