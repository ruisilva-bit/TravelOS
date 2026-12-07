import type { StaffCatalogOperations } from "@travelos/backend-core";
import { asOpaqueId } from "@travelos/backend-core";
import {
  AdminCatalogFromPlaceV1RequestSchema,
  AdminCatalogArchiveV1RequestSchema,
  AdminCatalogCreateV1RequestSchema,
  AdminCatalogItemV1ResponseSchema,
  AdminCatalogListV1QuerySchema,
  AdminCatalogListV1ResponseSchema,
  AdminCatalogSuppliersV1QuerySchema,
  AdminCatalogSuppliersV1ResponseSchema,
  AdminCatalogUpdateV1RequestSchema,
} from "@travelos/contracts/admin";

import { send, type AdminExpressApplication, type AdminRouteOptions } from "./admin-route-http.js";
import {
  cookieOf,
  handle,
  idParam,
  noQuery,
  parseBody,
  readOnly,
  requireOrigin,
  serialize,
} from "./quote-routes.js";

/** Money from JSON strings to bigint; absent and null stay as they are (null means unknown). */
const catalogInput = (body: Record<string, unknown>): Record<string, unknown> => {
  const money = (value: unknown) => (typeof value === "string" ? BigInt(value) : value);
  return {
    ...body,
    netSupplierMinor: money(body["netSupplierMinor"]),
    recommendedMinor: money(body["recommendedMinor"]),
    pvpMinor: money(body["pvpMinor"]),
  };
};

const itemView = (item: unknown) => AdminCatalogItemV1ResponseSchema.parse(serialize(item));

export const registerAdminCatalogRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  if (options.catalogOperations === undefined) return;
  const operations: StaffCatalogOperations = options.catalogOperations;

  application.get(
    "/api/admin/catalog",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminCatalogListV1QuerySchema, request.query);
      const items = await operations.listItems(cookieOf(request), {
        q: query.q === undefined || query.q === "" ? null : query.q,
        category: query.category ?? null,
        limit: query.limit,
      });
      send(response, 200, AdminCatalogListV1ResponseSchema.parse(serialize({ items })));
    }),
  );

  application.get(
    "/api/admin/catalog/suppliers",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminCatalogSuppliersV1QuerySchema, request.query);
      const items = await operations.listSuppliers(
        cookieOf(request),
        query.q === undefined || query.q === "" ? null : query.q,
      );
      send(response, 200, AdminCatalogSuppliersV1ResponseSchema.parse({ items: [...items] }));
    }),
  );

  application.post(
    "/api/admin/catalog",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const body = parseBody(AdminCatalogCreateV1RequestSchema, request.body);
      const item = await operations.createItem(cookieOf(request), catalogInput(body));
      send(response, 201, itemView(item));
    }),
  );

  application.post(
    "/api/admin/catalog/from-place",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const body = parseBody(AdminCatalogFromPlaceV1RequestSchema, request.body);
      // osmId is checked for its shape only; the item keeps the name, the address and the links.
      const item = await operations.createItemFromPlace(cookieOf(request), body);
      send(response, 201, itemView(item));
    }),
  );

  application.put(
    "/api/admin/catalog/:itemId",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const itemId = idParam(request, "itemId");
      const { expectedLockVersion, ...item } = parseBody(
        AdminCatalogUpdateV1RequestSchema,
        request.body,
      );
      const updated = await operations.updateItem(cookieOf(request), asOpaqueId(itemId), {
        expectedLockVersion: BigInt(expectedLockVersion),
        item: catalogInput(item),
      });
      send(response, 200, itemView(updated));
    }),
  );

  application.post(
    "/api/admin/catalog/:itemId/archive",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const itemId = idParam(request, "itemId");
      const body = parseBody(AdminCatalogArchiveV1RequestSchema, request.body);
      const archived = await operations.archiveItem(
        cookieOf(request),
        asOpaqueId(itemId),
        BigInt(body.expectedLockVersion),
      );
      send(response, 200, itemView(archived));
    }),
  );

  application.post(
    "/api/admin/quotes/:quoteId/lines/:lineId/save-to-catalog",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const quoteId = idParam(request, "quoteId");
      const lineId = idParam(request, "lineId");
      noQuery(request);
      const item = await operations.saveLineToCatalog(
        cookieOf(request),
        asOpaqueId(quoteId),
        asOpaqueId(lineId),
      );
      send(response, 201, itemView(item));
    }),
  );
};
