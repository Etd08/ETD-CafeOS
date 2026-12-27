// Usage: node scripts/new-cafe.js milk-cafe  (copies the shared cafe pages)
const fs = require("node:fs"), path = require("node:path");
const slug = process.argv[2];
if (!/^[a-z0-9][a-z0-9-]{2,30}$/.test(slug || "")) throw new Error("Give a cafe ID like milk-cafe");
const root = path.join(__dirname, "..");
fs.cpSync(path.join(root, "templates/cafe"), path.join(root, slug), {recursive: true});
console.log("Created", slug);
