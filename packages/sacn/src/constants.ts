/**
 * sACN protocol constants from ANSI E1.31-2018.
 */

/** sACN UDP port (ACN_SDT_MULTICAST_PORT) */
export const SACN_PORT = 5568;

/** Lowest universe usable for DMX data */
export const MIN_SACN_UNIVERSE = 1;

/** Highest universe usable for DMX data */
export const MAX_SACN_UNIVERSE = 63999;

/** Priority of a source that does not configure one */
export const DEFAULT_SACN_PRIORITY = 100;

/** Highest allowed priority; 0 is the lowest */
export const MAX_SACN_PRIORITY = 200;

/** DMX channels per universe */
export const MAX_SACN_SLOTS = 512;
