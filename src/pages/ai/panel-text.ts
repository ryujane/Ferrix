import { translateDynamic } from "../../i18n";

export const p = (key: string, values?: Record<string, unknown>) =>
  translateDynamic(`ai.panel.${key}`, values);
