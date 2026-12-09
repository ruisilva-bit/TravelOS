import { createUuidV7 } from "../../../packages/database/src/uuidv7.js";
import { agencyId, queryAsOwner, sqlLiteral } from "./trip-fixtures.js";

// Pictures and a faked Wikimedia Commons for the catalog picture integration tests (no network).

export const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
export const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
export const ATTRIBUTION = {
  author: "Ana Fotógrafa",
  licence: "CC BY-SA 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.png",
};
/** Commons is faked: every title is a free PNG with credits. */
export const fakeCommons = {
  resolve: async (fileTitle: string) => ({
    fileTitle,
    downloadUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Castelo.png",
    mime: "image/png" as const,
    width: 1,
    height: 1,
    attribution: ATTRIBUTION,
  }),
  download: async () => PNG_BYTES,
};

/** A qualified lead (customer, primary person) of the fixture agency, so that quotes can be created. */
export const seedQuoteLead = async (): Promise<string> => {
  const agency = sqlLiteral(agencyId);
  const customer = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
     VALUES ('${customer}'::uuid, ${agency}::uuid, 'Rita Catalogo')`,
  );
  const person = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."person" ("id", "agencyId", "givenName", "familyName")
     VALUES ('${person}'::uuid, ${agency}::uuid, 'Rita', 'Catalogo')`,
  );
  await queryAsOwner(
    `INSERT INTO "crm"."customer_person" ("agencyId", "customerId", "personId", "role", "isPrimary")
     VALUES (${agency}::uuid, '${customer}'::uuid, '${person}'::uuid, 'PRIMARY_CONTACT', true)`,
  );
  const lead = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                 "state", "lockVersion", "customerId")
     VALUES ('${lead}'::uuid, ${agency}::uuid, 'WEBSITE', 'Rita', 'Catalogo', 'OPEN', 1, '${customer}'::uuid)`,
  );
  return lead;
};
