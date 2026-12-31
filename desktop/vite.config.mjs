import { defineConfig } from "vite";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

const directory=fileURLToPath(new URL(".",import.meta.url));
const packageInfo=JSON.parse(readFileSync(new URL("./package.json",import.meta.url),"utf8"));
let revision="";
try{
  revision=process.env.HAPPYLOG_COMMIT||execFileSync("git",["rev-parse","--short=7","HEAD"],{cwd:directory,encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();
}catch{}

export default defineConfig({
  clearScreen: false,
  define: {
    __HAPPYLOG_VERSION__: JSON.stringify(packageInfo.version),
    __HAPPYLOG_RELEASE_DATE__: JSON.stringify(process.env.HAPPYLOG_RELEASE_DATE?.trim()||""),
    __HAPPYLOG_COMMIT__: JSON.stringify(revision.slice(0,7)),
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Rust build artifacts are watched by Tauri; Vite only reloads the frontend.
      ignored: ["**/src-tauri/**"],
    },
  },
});
