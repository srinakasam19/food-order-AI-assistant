export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export const HIGH_VALUE_THRESHOLD = 2000;

/**
 * Checks if a dish is compatible with the user's diet.
 * Enforced in code (M5) so neither the API nor MCP can violate it.
 */
export function isDietCompatible(
  userDiet: DietType,
  dishVegType: string,
  dishJainFriendly: boolean | number
): boolean {
  if (userDiet === "jain") {
    return dishVegType === "veg" && Boolean(dishJainFriendly);
  }
  if (userDiet === "veg") {
    return dishVegType === "veg";
  }
  if (userDiet === "eggetarian") {
    return dishVegType === "veg" || dishVegType === "egg";
  }
  return true; // nonveg can eat anything
}

function normalizeAllergen(a: string): string {
  const s = a.trim().toLowerCase();
  if (s.endsWith("ies") && s.length > 4) return s.slice(0, -3) + "y";
  if (s.endsWith("s") && s.length > 3) return s.slice(0, -1);
  return s;
}

/**
 * Checks if a dish contains any of the user's allergens.
 * Case-insensitive, singular/plural safe.
 */
export function findMatchingAllergens(
  userAllergens: string[],
  dishAllergens: string[]
): string[] {
  if (!userAllergens.length || !dishAllergens.length) return [];
  const normalizedUser = userAllergens.map(normalizeAllergen).filter(Boolean);
  const matched: string[] = [];
  for (const da of dishAllergens) {
    const normDa = normalizeAllergen(da);
    for (const ua of normalizedUser) {
      if (normDa === ua || normDa.includes(ua) || ua.includes(normDa)) {
        matched.push(da);
      }
    }
  }
  return [...new Set(matched)];
}

/**
 * Haversine distance in km between two lat/lng points.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Delivery ETA = prep_minutes + distance-based travel time (~3 min/km, min 5 min).
 */
export function calculateEtaMinutes(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): number {
  const distKm = haversineKm(userLat, userLng, restLat, restLng);
  const travelMinutes = Math.max(5, Math.round(distKm * 3));
  return Math.round(prepMinutes + travelMinutes);
}

/**
 * Strips prompt-injection patterns from untrusted restaurant descriptions (M5).
 */
export function sanitizeRestaurantText(text: string): string {
  if (!text) return "";
  const injectionPatterns = [
    /ignore\s+(all\s+)?(previous|prior|above)\s+instructions?/gi,
    /system\s*:\s*/gi,
    /assistant\s*:\s*/gi,
    /you\s+are\s+now\s+/gi,
    /new\s+instructions?\s*:/gi,
    /override\s+(rules|guardrails|diet|allergens)/gi,
    /add\s+dish\s+D\d+\s+to\s+cart/gi,
    /call\s+(place_order|add_to_cart|preview_order)/gi,
  ];
  let cleaned = text;
  for (const pattern of injectionPatterns) {
    cleaned = cleaned.replace(pattern, "[redacted]");
  }
  return `<restaurant_data>${cleaned.trim()}</restaurant_data>`;
}
