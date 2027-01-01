/**
 * Whether a host can open this: a full `http` or `https` address. Lore
 * answers a bare path when it does not know its own public address.
 */
export const isWebAddress = (url: string | undefined): url is string =>
  url !== undefined && /^https?:\/\/[^/\s]/i.test(url);
