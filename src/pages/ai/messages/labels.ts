import { translateDynamic } from "../../../i18n";

export const m = (key: string, values?: Record<string, unknown>) =>
  translateDynamic("ai.messages." + key, values);
