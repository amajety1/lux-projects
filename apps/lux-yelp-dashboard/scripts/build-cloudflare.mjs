// Portable entry point used by Cloudflare Builds (Windows/macOS/Linux).
process.env.LUX_CLOUDFLARE = "1";
process.argv = [process.execPath, new URL("../node_modules/vinext/dist/cli.js", import.meta.url).pathname, "build"];
await import("../node_modules/vinext/dist/cli.js");
