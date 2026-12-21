import { injectSpeedInsights } from "@vercel/speed-insights";
import { inject } from "@vercel/analytics";

import { recordAcquisition } from "./acquisition";

inject();
recordAcquisition();
injectSpeedInsights({ softNavs: false });
