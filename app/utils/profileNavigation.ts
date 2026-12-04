export const hasViewAccess = (permissions: Record<string, string[]>, hasProfile: boolean, key: string) =>
  !hasProfile || (Array.isArray(permissions[key]) && permissions[key].length > 0);

export function profileNavigationLinks<T extends { link: string }>(base: T[], granted: T[], hasProfile: boolean): T[] {
  const candidates = [...(hasProfile ? base.filter((item) => item.link === "/dashboard") : base), ...granted];
  return candidates.filter((item, index) => candidates.findIndex((other) => other.link === item.link) === index);
}
export const CONFIGURATION_VIEW_KEYS = [
  "configuration", "users", "profiles", "homeSettings", "periods", "dimensions", "dependencies", "validations", "organigrama",
];

