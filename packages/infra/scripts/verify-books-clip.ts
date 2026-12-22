/**
 * The Books web app (https://books.wainwright.fun) must appear as a Home
 * Screen Web Clip in every child's generated profile: hidden from the
 * launcher, allowed by the web content filter, pinned to the Home Screen.
 *
 * Also checks that existing family-app clip URLs and PayloadUUIDs stay the
 * same, so reinstalling a profile keeps each clip's localStorage.
 *
 * Run: npx tsx packages/infra/scripts/verify-books-clip.ts
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, generateProfile, webClipSites } from "../../shared/scripts/config.js";
import { websiteIconFilename, websiteIconKeys } from "../../shared/scripts/icons.js";
import { resolveChildConfig, listChildSubdomains } from "../../shared/scripts/resolve.js";

const BOOKS_URL = "https://books.wainwright.fun";
const BOOKS_ICON = "books.wainwright.fun.png";
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const FAMILY_CLIPS = [
  { name: "Snacks", url: "https://snacks.wainwright.fun" },
  { name: "Tickets", url: "https://tickets.wainwright.fun" },
  { name: "Brush Time", url: "https://brush.wainwright.fun" },
  { name: "Café Sixty Five", url: "https://kitchen.wainwright.fun" },
] as const;

/** Must match stableUuid() in packages/shared/scripts/config.ts. */
function expectedStableUuid(seed: string): string {
  const hex = createHash("sha1").update(seed).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-").toUpperCase();
}

function uuidsByIdentifier(xml: string): Map<string, string> {
  const found = new Map<string, string>();
  const re =
    /<key>PayloadIdentifier<\/key>\s*<string>([^<]+)<\/string>[\s\S]*?<key>PayloadUUID<\/key>\s*<string>([^<]+)<\/string>/g;
  for (const match of xml.matchAll(re)) {
    found.set(match[1], match[2]);
  }
  return found;
}

const config = loadConfig();
let failures = 0;

if (websiteIconFilename(BOOKS_URL) !== BOOKS_ICON) {
  console.error(`✗ icon filename for ${BOOKS_URL} is ${websiteIconFilename(BOOKS_URL)}`);
  failures++;
}
const iconKeys = websiteIconKeys({ url: BOOKS_URL });
if (!iconKeys.includes(`website-icons/${BOOKS_ICON}`)) {
  console.error(`✗ icon keys for ${BOOKS_URL}: ${iconKeys.join(", ")}`);
  failures++;
}
for (const iconPath of [
  join(REPO_ROOT, "public", "website-icons", BOOKS_ICON),
  join(REPO_ROOT, "packages", "shared", "public", "website-icons", BOOKS_ICON),
]) {
  if (!existsSync(iconPath)) {
    console.error(`✗ renamed Books icon missing: ${iconPath}`);
    failures++;
  }
}

for (const sub of listChildSubdomains(config)) {
  const resolved = resolveChildConfig(
    config,
    sub,
    new Date().toISOString(),
    config.restrictions ?? []
  );

  const books = resolved.websites.find((w) => w.url === BOOKS_URL);
  if (!books) {
    console.error(`✗ ${sub}: Books missing from resolved websites`);
    failures++;
    continue;
  }
  if (books.hidden !== true || books.web_clip !== true) {
    console.error(`✗ ${sub}: Books must be hidden with web_clip: true`);
    failures++;
  }
  if (books.name !== "Books") {
    console.error(`✗ ${sub}: Books clip name is ${JSON.stringify(books.name)}`);
    failures++;
  }

  const visibleOnSite = resolved.items.some(
    (item) => item.kind === "website" && item.url === BOOKS_URL
  );
  if (visibleOnSite) {
    console.error(`✗ ${sub}: Books is visible on the child site (should be hidden)`);
    failures++;
  }

  const clips = webClipSites(resolved);
  const booksClip = clips.find((c) => c.url === BOOKS_URL);
  if (!booksClip) {
    console.error(`✗ ${sub}: Books missing from webClipSites()`);
    failures++;
    continue;
  }

  const profile = generateProfile(resolved, resolved.restrictions);
  const payloadOk =
    profile.includes("com.apple.webClip.managed") &&
    profile.includes(BOOKS_URL) &&
    profile.includes("<string>Books</string>");
  if (!payloadOk) {
    console.error(`✗ ${sub}: profile XML missing Books web clip payload`);
    failures++;
    continue;
  }

  const filterOk =
    profile.includes("com.apple.webcontent-filter") &&
    profile.includes("<key>AllowListBookmarks</key>") &&
    profile.includes(BOOKS_URL);
  if (!filterOk) {
    console.error(`✗ ${sub}: web content filter does not allow ${BOOKS_URL}`);
    failures++;
  }
  if (profile.includes("books.wainwright.email")) {
    console.error(`✗ ${sub}: profile still mentions books.wainwright.email`);
    failures++;
  }

  if (!profile.includes("com.apple.webapp")) {
    console.error(`✗ ${sub}: com.apple.webapp missing from bundle allowlist`);
    failures++;
    continue;
  }

  const uuids = uuidsByIdentifier(profile);
  const identifier = resolved.profile.identifier;
  const booksUuid = expectedStableUuid(`${identifier}|webclip|${BOOKS_URL}`);
  const booksPayloadId = `${identifier}.webclip.${booksUuid.toLowerCase()}`;
  if (uuids.get(booksPayloadId) !== booksUuid) {
    console.error(`✗ ${sub}: Books Web Clip UUID is not the stable URL seed`);
    failures++;
  }

  for (const family of FAMILY_CLIPS) {
    const site = resolved.websites.find((w) => w.url === family.url);
    if (!site || site.web_clip !== true) {
      console.error(`✗ ${sub}: ${family.name} clip URL changed or missing (${family.url})`);
      failures++;
      continue;
    }
    const uuid = expectedStableUuid(`${identifier}|webclip|${family.url}`);
    const payloadId = `${identifier}.webclip.${uuid.toLowerCase()}`;
    if (uuids.get(payloadId) !== uuid) {
      console.error(`✗ ${sub}: ${family.name} Web Clip UUID changed`);
      failures++;
    }
    if (!profile.includes(family.url)) {
      console.error(`✗ ${sub}: profile XML missing ${family.url}`);
      failures++;
    }
  }

  console.log(
    `✓ ${sub}: hidden from site, ${clips.length} web clips incl. Books, existing family clip UUIDs unchanged`
  );
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll children have the Books web clip.");
