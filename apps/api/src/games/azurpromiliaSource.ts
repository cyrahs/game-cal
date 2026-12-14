import type { RuntimeEnv } from "../lib/runtimeEnv.js";
import type { AzurPromiliaNotice } from "./azurpromilia.js";

export async function fetchAzurPromiliaNotices(_env: RuntimeEnv): Promise<AzurPromiliaNotice[]> {
  throw new Error("Azur Promilia notice source not implemented yet");
}
