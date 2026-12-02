import { createContext, useContext } from "react";
import type { ReactNode } from "react";

/** Permission ids of the signed-in staff session, or null when the server did not say (then the UI falls back to 403 handling). */
const PermissionsContext = createContext<ReadonlySet<string> | null>(null);

export function PermissionsProvider({
  permissions,
  children,
}: {
  readonly permissions: readonly string[] | undefined;
  readonly children: ReactNode;
}) {
  return (
    <PermissionsContext.Provider value={permissions === undefined ? null : new Set(permissions)}>
      {children}
    </PermissionsContext.Provider>
  );
}

/** true or false when the session permissions are known; null when they are not. */
export const useHasPermission = (permissionId: string): boolean | null => {
  const permissions = useContext(PermissionsContext);
  return permissions === null ? null : permissions.has(permissionId);
};
