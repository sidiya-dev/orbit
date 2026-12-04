const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://orbit:orbit@localhost:5432/orbit',
  simToken: process.env.SIM_TOKEN ?? '',
  hqToken: process.env.HQ_TOKEN ?? '',
  explorerToken: process.env.EXPLORER_TOKEN ?? '',
  // Optional phone number of the base station: the explorer's app offers a text message when it has no data signal.
  basePhone: process.env.BASE_PHONE ?? '',
  camp: { lat: num(process.env.CAMP_LAT, -24.727), lon: num(process.env.CAMP_LON, 15.34) },
  promptTimeoutS: num(process.env.PROMPT_TIMEOUT_S, 120), // gloves, wind, a pocket: two minutes, with the question repeated at 30 s
  dispatchTimeoutS: num(process.env.DISPATCH_TIMEOUT_S, 240),
  silenceS: num(process.env.SILENCE_S, 120),
  evalIntervalMs: 5000,
};

// Helicopter landing zone, ~1.5 km north-east of camp
export const helipad = { lat: config.camp.lat + 0.01, lon: config.camp.lon + 0.01 };

/** Move base camp (and the landing zone with it). Objects are updated in place so every importer sees it. */
export function setCamp(lat: number, lon: number) {
  Object.assign(config.camp, { lat, lon });
  Object.assign(helipad, { lat: lat + 0.01, lon: lon + 0.01 });
}
