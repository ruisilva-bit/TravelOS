// Wikimedia Commons pictures for staff: the search answer and the import answer are read here. Anything unexpected
// is dropped, never passed through; a picture is only ever a free JPEG, PNG or WebP on the Wikimedia upload host.
// No I/O here.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image-record.js";
import {
  httpsUrlOrNull,
  hasControlCharacter,
  isNonEmptyObject,
  stripHtml,
  text,
  within,
} from "./upstream-values.js";

export interface PlacePhoto {
  readonly fileTitle: string;
  readonly thumbUrl: string;
  readonly fullUrl: string;
  readonly width: number;
  readonly height: number;
  readonly mime: "image/jpeg" | "image/png" | "image/webp";
  readonly author: string | null;
  readonly licence: string;
  readonly licenceUrl: string | null;
  readonly sourceUrl: string | null;
}

/** A Commons file resolved for import: the 1600 px copy to download and the credits to keep. */
export interface CommonsImageFile {
  readonly fileTitle: string;
  readonly downloadUrl: string;
  readonly mime: PlacePhoto["mime"];
  readonly width: number;
  readonly height: number;
  readonly attribution: QuoteImageAttribution;
}

const ALLOWED_PHOTO_MIMES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);
/** CC0, public domain and CC BY / CC BY-SA (any version). Non-commercial and no-derivatives licences are refused. */
const FREE_LICENCE =
  /^(?:CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)?(?: \d\.\d)?(?: (?:Unported|International))?)$/iu;

export const isFreeLicence = (name: string): boolean => FREE_LICENCE.test(name.trim());

const isPlausibleFileTitle = (title: string): boolean =>
  title.length >= 6 && title.length <= 240 && title === title.trim() && !hasControlCharacter(title);

interface CommonsPage {
  readonly index: number;
  readonly title: string;
  readonly info: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
}

/** The pages of a Commons API answer, in their order (the search order when there is one). */
export const commonsPagesFrom = (raw: unknown): CommonsPage[] => {
  if (!isNonEmptyObject(raw) || raw["error"] !== undefined) return [];
  const query = isNonEmptyObject(raw["query"]) ? raw["query"] : {};
  const pages = isNonEmptyObject(query["pages"]) ? Object.values(query["pages"]) : [];
  const result: CommonsPage[] = [];
  for (const page of pages) {
    if (!isNonEmptyObject(page) || typeof page["title"] !== "string") continue;
    // A title the strict contract could not carry (too long or padded) drops the file, not the whole search.
    if (!isPlausibleFileTitle(page["title"])) continue;
    const imageinfo = Array.isArray(page["imageinfo"]) ? page["imageinfo"][0] : undefined;
    if (!isNonEmptyObject(imageinfo)) continue;
    const metadata = isNonEmptyObject(imageinfo["extmetadata"]) ? imageinfo["extmetadata"] : {};
    result.push({
      index: typeof page["index"] === "number" ? page["index"] : 0,
      title: page["title"],
      info: imageinfo,
      metadata,
    });
  }
  return result.sort((left, right) => left.index - right.index);
};

const metadataValue = (metadata: Record<string, unknown>, key: string): unknown => {
  const entry = metadata[key];
  return isNonEmptyObject(entry) ? entry["value"] : undefined;
};

/** The licence and credits of a Commons file, or null when it is not free. */
export const attributionFromCommons = (page: {
  readonly info: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
}): QuoteImageAttribution | null => {
  const licenceValue = metadataValue(page.metadata, "LicenseShortName");
  const licence = text(licenceValue, 80);
  if (licence === null || !isFreeLicence(licence)) return null;
  return {
    author: stripHtml(metadataValue(page.metadata, "Artist")),
    licence,
    licenceUrl: httpsUrlOrNull(metadataValue(page.metadata, "LicenseUrl")),
    sourceUrl: httpsUrlOrNull(page.info["descriptionurl"]),
  };
};

/**
 * Only the Wikimedia upload hosts, over https, with no port: where a picture may come from. Commons now serves
 * the scaled copies (thumburl) from thumb.wikimedia.org and the originals from upload.wikimedia.org.
 */
export const isAllowedPhotoHost = (url: string): boolean =>
  url.startsWith("https://upload.wikimedia.org/") || url.startsWith("https://thumb.wikimedia.org/");

/** A search hit for the picker: a free JPEG, PNG or WebP on the Wikimedia upload host. */
export const photoFromCommons = (page: CommonsPage): PlacePhoto | null => {
  if (!page.title.startsWith("File:")) return null;
  const mime = page.info["mime"];
  if (typeof mime !== "string" || !ALLOWED_PHOTO_MIMES.has(mime)) return null;
  const attribution = attributionFromCommons(page);
  if (attribution === null) return null;
  const thumbUrl = httpsUrlOrNull(page.info["thumburl"] ?? page.info["url"]);
  const fullUrl = httpsUrlOrNull(page.info["url"]);
  if (thumbUrl === null || fullUrl === null) return null;
  if (!isAllowedPhotoHost(thumbUrl) || !isAllowedPhotoHost(fullUrl)) return null;
  const width = page.info["width"];
  const height = page.info["height"];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if ((width as number) < 1 || (height as number) < 1) return null;
  return validPhotoOrNull({
    fileTitle: page.title,
    thumbUrl,
    fullUrl,
    width: width as number,
    height: height as number,
    mime: mime as PlacePhoto["mime"],
    author: attribution.author,
    licence: attribution.licence,
    licenceUrl: attribution.licenceUrl,
    sourceUrl: attribution.sourceUrl,
  });
};

const validPhotoOrNull = (photo: PlacePhoto): PlacePhoto | null =>
  isPlausibleFileTitle(photo.fileTitle) &&
  photo.licence.length >= 1 &&
  photo.licence.length <= 80 &&
  within(photo.author, 200) &&
  photo.thumbUrl.length <= 1000 &&
  photo.fullUrl.length <= 1000 &&
  within(photo.licenceUrl, 1000) &&
  within(photo.sourceUrl, 1000)
    ? photo
    : null;

export const photosFromCommons = (raw: unknown, limit: number): PlacePhoto[] =>
  commonsPagesFrom(raw)
    .map(photoFromCommons)
    .filter((photo): photo is PlacePhoto => photo !== null)
    .slice(0, limit);

/**
 * The import view of an answer to `titles=<file>`: the page of that title when it is a free JPEG, PNG or WebP on
 * the upload host, with its 1600 px copy (the original when smaller). Null otherwise.
 */
export const commonsImageFileFrom = (raw: unknown, fileTitle: string): CommonsImageFile | null => {
  const page = commonsPagesFrom(raw).find((entry) => entry.title === fileTitle);
  if (page === undefined) return null;
  const mime = page.info["mime"];
  if (typeof mime !== "string" || !ALLOWED_PHOTO_MIMES.has(mime)) return null;
  const attribution = attributionFromCommons(page);
  if (attribution === null) return null;
  const downloadUrl = httpsUrlOrNull(page.info["thumburl"] ?? page.info["url"]);
  if (downloadUrl === null || !isAllowedPhotoHost(downloadUrl)) return null;
  const width = page.info["width"];
  const height = page.info["height"];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if ((width as number) < 1 || (height as number) < 1) return null;
  return {
    fileTitle,
    downloadUrl,
    mime: mime as PlacePhoto["mime"],
    width: width as number,
    height: height as number,
    attribution,
  };
};

/** A file title as Commons names it: "File:" then a name with no control characters. */
export const normalizeCommonsFileTitle = (raw: unknown): string => {
  if (typeof raw !== "string") throw new InputValidationError("Commons file title is invalid");
  const title = raw.trim();
  if (
    !title.startsWith("File:") ||
    title.length < 6 ||
    title.length > 240 ||
    hasControlCharacter(title)
  ) {
    throw new InputValidationError("Commons file title is invalid");
  }
  return title;
};
