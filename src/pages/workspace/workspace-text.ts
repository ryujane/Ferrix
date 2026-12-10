import { translateDynamic } from "../../i18n";

export const workspaceT = (key: string, values?: Record<string, unknown>) =>
  translateDynamic(`workspace.${key}`, values);
