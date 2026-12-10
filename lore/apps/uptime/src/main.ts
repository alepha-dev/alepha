import { Alepha, run } from "alepha";
import { AlephaCache } from "alepha/cache";
import { AlephaEmailCloudflare } from "alepha/email/cloudflare";
import { AlephaScheduler } from "alepha/scheduler";

import { UptimeWatch } from "./UptimeWatch.ts";

const alepha = Alepha.create({ env: { APP_NAME: "LORE_UPTIME" } });

alepha.with(AlephaCache);
alepha.with(AlephaScheduler);
alepha.with(AlephaEmailCloudflare);
alepha.with(UptimeWatch);

run(alepha);
