// Portable entry point used by Cloudflare Builds (Windows/macOS/Linux).
import {existsSync, readFileSync, writeFileSync} from "node:fs";
process.env.LUX_CLOUDFLARE = "1";
process.argv = [process.execPath, new URL("../node_modules/vinext/dist/cli.js", import.meta.url).pathname, "build"];
const finish = process.exit.bind(process);
process.exit = (code = 0) => {
 if (code) return finish(code);
 try {ensureFollowUpCron();} catch (error) {console.error(error); return finish(1);}
 return finish(0);
};
await import("../node_modules/vinext/dist/cli.js");

function ensureFollowUpCron() {
 const path = new URL("../dist/server/wrangler.json", import.meta.url);
 if (!existsSync(path)) throw new Error("Cloudflare build did not emit dist/server/wrangler.json");
 const config = JSON.parse(readFileSync(path, "utf8"));
 config.triggers = {...(config.triggers || {}), crons: ["* * * * *"]};
 config.durable_objects = {bindings: [{name: "INBOX_EVENTS", class_name: "InboxEvents"}]};
 config.migrations = [{tag: "v1-inbox-events", new_sqlite_classes: ["InboxEvents"]}];
 if (!config.vars) config.vars = {};
 config.vars.APP_ORIGIN ||= "https://lux-yelp-dashboard.aniketmaj21.workers.dev";
 config.observability = {enabled: true, head_sampling_rate: 1};
 writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
}
