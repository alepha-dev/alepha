/**
 * The model behind the tenant tank: what a number of tenants costs a month on
 * Cloudflare, and the names they get.
 */

/** What one tenant uses in a month: a busy small business. */
export const TENANT_USAGE = {
  requests: 500_000,
  /** CPU time of one request, in milliseconds. */
  cpuMs: 10,
  d1Gb: 0.8,
  r2Gb: 1.6,
};

/** The Workers Paid plan: its monthly minimum, and what it includes. */
const PLAN = 5;

/** What each resource includes a month for the whole account, and its price per unit past that. */
const METERS = [
  { used: TENANT_USAGE.requests / 1e6, included: 10, price: 0.3 },
  {
    used: (TENANT_USAGE.requests * TENANT_USAGE.cpuMs) / 1e6,
    included: 30,
    price: 0.02,
  },
  { used: TENANT_USAGE.d1Gb, included: 5, price: 0.75 },
  { used: TENANT_USAGE.r2Gb, included: 10, price: 0.0185 },
];

/** The account's bill for a month, in dollars. */
export const monthlyCost = (tenants: number): number =>
  METERS.reduce(
    (total, meter) =>
      total + Math.max(0, meter.used * tenants - meter.included) * meter.price,
    PLAN,
  );

/** As many as the tank holds while its names can still be read. */
export const TANK_LIMIT = 24;

const MOODS = [
  "Enormous",
  "Tiny",
  "Grumpy",
  "Sleepy",
  "Suspicious",
  "Wobbly",
  "Ancient",
  "Polite",
  "Furious",
  "Invisible",
  "Soggy",
  "Dramatic",
];

const STYLES = [
  "Splendid",
  "Golden",
  "Cosmic",
  "Velvet",
  "Royal",
  "Electric",
  "Haunted",
  "Glorious",
  "Crispy",
  "Spicy",
  "Magnetic",
  "Legendary",
];

const BEINGS = [
  "Goblin",
  "Walrus",
  "Wizard",
  "Pickle",
  "Otter",
  "Kraken",
  "Noodle",
  "Llama",
  "Teapot",
  "Dragon",
  "Badger",
  "Muffin",
];

/** The tenant already in the tank when the page opens, the same on the server and in the browser. */
export const FIRST_TENANT = "Enormous Splendid Goblin";

/** A name nobody in the tank has, three words drawn at random. */
export const tenantName = (
  taken: string[],
  random: () => number = Math.random,
): string => {
  const pick = (words: string[]) => words[Math.floor(random() * words.length)];
  let name: string;
  do {
    name = `${pick(MOODS)} ${pick(STYLES)} ${pick(BEINGS)}`;
  } while (taken.includes(name));
  return name;
};
