// Puts the App Store page's texts and pictures in App Store Connect. It
// prepares a version and never submits one.
//
//   bun connect.ts status              what each language has, and the plans' states
//   bun connect.ts texts               listing.json, the categories and the review notes
//   bun connect.ts pictures <lang>...  out/<lang>/, replacing the pictures there
//
// Needs an App Store Connect API key in the environment: ASC_KEY_ID,
// ASC_ISSUER_ID and ASC_KEY_PATH, the path of its .p8 file.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const API = "https://api.appstoreconnect.apple.com";
const APP = "6807280649";
/** The App Store's name for a language whose folder is called something else. */
const LOCALES: Record<string, string> = { en: "en-US", fr: "fr-FR", de: "de-DE", es: "es-ES" };
const SCENES = ["read", "ask", "thread", "notes", "shelf", "night"];
const DISPLAYS = { iphone: "APP_IPHONE_67", ipad: "APP_IPAD_PRO_3GEN_129" };

interface Resource {
  id: string;
  attributes: Record<string, any>;
}
interface UploadOperation {
  method: string;
  url: string;
  offset: number;
  length: number;
  requestHeaders: { name: string; value: string }[];
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}: see the top of connect.ts`);
  return value;
}

const key = createPrivateKey(readFileSync(env("ASC_KEY_PATH")));
let token = { value: "", madeAt: 0 };

function bearer(): string {
  const now = Math.floor(Date.now() / 1000);
  if (now - token.madeAt > 600) {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const head = part({ alg: "ES256", kid: env("ASC_KEY_ID"), typ: "JWT" });
    const body = part({ iss: env("ASC_ISSUER_ID"), iat: now, exp: now + 1100, aud: "appstoreconnect-v1" });
    const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" });
    token = { value: `${head}.${body}.${signature.toString("base64url")}`, madeAt: now };
  }
  return token.value;
}

async function call(method: string, path: string, body?: object): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(path.startsWith("http") ? path : API + path, {
      method,
      headers: { authorization: `Bearer ${bearer()}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (response.ok) return text ? JSON.parse(text) : {};
    // A write that failed on Apple's side may have been done; only a read is sent again.
    const again = response.status === 429 || (response.status >= 500 && method === "GET");
    if (!again || attempt === 3) throw new Error(`${method} ${path}: ${response.status}\n${text.slice(0, 1500)}`);
    await Bun.sleep(5000 * (attempt + 1));
  }
}

async function list(path: string): Promise<Resource[]> {
  const found: Resource[] = [];
  for (let next: string | undefined = path; next; ) {
    const page: any = await call("GET", next);
    found.push(...page.data);
    next = page.links?.next;
  }
  return found;
}

const to = (type: string, id: string) => ({ data: { type, id } });

/** The version being prepared and the app's own page beside it. Apple allows one of each. */
async function prepared(): Promise<{ version: Resource; info: Resource }> {
  const versions = await list(`/v1/apps/${APP}/appStoreVersions?filter[platform]=IOS`);
  const version = versions.find(({ attributes }) =>
    ["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"].includes(
      attributes.appStoreState,
    ),
  );
  if (!version) throw new Error("No version is being prepared: add one in App Store Connect first");
  const infos = await list(`/v1/apps/${APP}/appInfos`);
  const info = infos.find(({ attributes }) => attributes.appStoreState !== "READY_FOR_SALE");
  if (!info) throw new Error("The app's page cannot be edited now");
  return { version, info };
}

async function putLocalization(
  [type, relationship, parentType, parent]: [string, string, string, Resource],
  locale: string,
  attributes: object,
): Promise<void> {
  const existing = await list(`/v1/${parentType}/${parent.id}/${type}?limit=50`);
  const id = existing.find((one) => one.attributes.locale === locale)?.id;
  if (id) await call("PATCH", `/v1/${type}/${id}`, { data: { type, id, attributes } });
  else {
    const relationships = { [relationship]: to(parentType, parent.id) };
    await call("POST", `/v1/${type}`, { data: { type, attributes: { locale, ...attributes }, relationships } });
  }
}

async function texts(): Promise<void> {
  const { version, info } = await prepared();
  const listing: Record<string, Record<string, string>> = await Bun.file(`${import.meta.dir}/listing.json`).json();
  for (const [locale, { name, subtitle, privacyPolicyUrl, ...page }] of Object.entries(listing)) {
    const app = { name, subtitle, privacyPolicyUrl };
    await putLocalization(["appInfoLocalizations", "appInfo", "appInfos", info], locale, app);
    await putLocalization(
      ["appStoreVersionLocalizations", "appStoreVersion", "appStoreVersions", version],
      locale,
      page,
    );
    console.log(`${locale}: texts`);
  }
  const relationships = {
    primaryCategory: to("appCategories", "BOOKS"),
    secondaryCategory: to("appCategories", "EDUCATION"),
  };
  await call("PATCH", `/v1/appInfos/${info.id}`, { data: { type: "appInfos", id: info.id, relationships } });

  console.log("categories");

  const notes = await Bun.file(`${import.meta.dir}/review-notes.txt`).text();
  const review = (await call("GET", `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`)).data as Resource | null;
  // Apple takes the notes only together with the contact, which is a person's own and not kept here.
  if (!review?.attributes.contactPhone) {
    console.log("Review notes left as they are: fill in the review contact in App Store Connect first");
    return;
  }
  const attributes = { notes: notes.trim(), demoAccountRequired: false };
  await call("PATCH", `/v1/appStoreReviewDetails/${review.id}`, {
    data: { type: "appStoreReviewDetails", id: review.id, attributes },
  });
  console.log("review notes");
}

async function uploadPicture(set: string, path: string): Promise<string> {
  const type = "appScreenshots";
  const bytes = await Bun.file(path).bytes();
  const attributes = { fileName: path.slice(path.lastIndexOf("/") + 1), fileSize: bytes.length };
  const relationships = { appScreenshotSet: to("appScreenshotSets", set) };
  const { data } = await call("POST", `/v1/${type}`, { data: { type, attributes, relationships } });
  for (const { method, url, offset, length, requestHeaders } of data.attributes.uploadOperations as UploadOperation[]) {
    const response = await fetch(url, {
      method,
      headers: requestHeaders.map(({ name, value }) => [name, value] as [string, string]),
      body: bytes.slice(offset, offset + length),
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error(`Uploading ${path}: ${response.status}`);
  }
  const sourceFileChecksum = createHash("md5").update(bytes).digest("hex");
  await call("PATCH", `/v1/${type}/${data.id}`, {
    data: { type, id: data.id, attributes: { uploaded: true, sourceFileChecksum } },
  });
  return data.id;
}

async function pictures(version: Resource, lang: string): Promise<void> {
  const locale = LOCALES[lang] ?? lang;
  const localizations = await list(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`);
  const localization = localizations.find(({ attributes }) => attributes.locale === locale);
  if (!localization) throw new Error(`${locale} has no texts yet`);
  const sets = await list(`/v1/appStoreVersionLocalizations/${localization.id}/appScreenshotSets`);
  for (const [device, screenshotDisplayType] of Object.entries(DISPLAYS)) {
    const files = SCENES.map((scene) => `${import.meta.dir}/out/${lang}/${device}-${scene}.png`);
    for (const file of files) if (!(await Bun.file(file).exists())) throw new Error(`${file} is missing: render first`);
    let set = sets.find(({ attributes }) => attributes.screenshotDisplayType === screenshotDisplayType)?.id;
    if (!set) {
      const relationships = { appStoreVersionLocalization: to("appStoreVersionLocalizations", localization.id) };
      const data = { type: "appScreenshotSets", attributes: { screenshotDisplayType }, relationships };
      set = (await call("POST", "/v1/appScreenshotSets", { data })).data.id as string;
    }
    for (const { id } of await list(`/v1/appScreenshotSets/${set}/appScreenshots`))
      await call("DELETE", `/v1/appScreenshots/${id}`);
    const ids: string[] = [];
    for (const file of files) ids.push(await uploadPicture(set, file));
    await call("PATCH", `/v1/appScreenshotSets/${set}/relationships/appScreenshots`, {
      data: ids.map((id) => ({ type: "appScreenshots", id })),
    });
  }
  console.log(`${lang}: 12 pictures`);
}

async function status(): Promise<void> {
  const { version } = await prepared();
  console.log(`Version ${version.attributes.versionString}: ${version.attributes.appStoreState}`);
  for (const { id, attributes } of await list(
    `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`,
  )) {
    const sets = await list(`/v1/appStoreVersionLocalizations/${id}/appScreenshotSets`);
    const counts = await Promise.all(
      sets.map(async (set) => {
        const shots = await list(`/v1/appScreenshotSets/${set.id}/appScreenshots`);
        const done = shots.filter((shot) => shot.attributes.assetDeliveryState.state === "COMPLETE").length;
        return `${set.attributes.screenshotDisplayType} ${done}/${shots.length}`;
      }),
    );
    console.log(`${attributes.locale}: ${counts.toSorted().join(", ") || "no pictures"}`);
  }
  for (const group of await list(`/v1/apps/${APP}/subscriptionGroups`))
    for (const { attributes } of await list(`/v1/subscriptionGroups/${group.id}/subscriptions`))
      console.log(`${attributes.productId}: ${attributes.state}`);
}

const [command, ...langs] = process.argv.slice(2);
if (command === "status") await status();
else if (command === "texts") await texts();
else if (command === "pictures" && langs.length > 0) {
  const { version } = await prepared();
  await Promise.all(langs.map((lang) => pictures(version, lang)));
} else throw new Error("bun connect.ts status | texts | pictures <lang>...");
