import { Text } from "nsh";
import { Tooltip as BaseTooltip, type TooltipProps } from "nsh/base";

export function Tooltip(props: {
  label: string;
  textClass?: string;
  align?: TooltipProps["align"];
  open?: boolean;
  onOpenChange?: TooltipProps["onOpenChange"];
}) {
  return (
    <BaseTooltip
      align={props.align}
      open={props.open}
      onOpenChange={props.onOpenChange}
      class="max-w-[360px] rounded-md border border-border-strong bg-popover px-2.5 py-1.5 shadow-md font-sans"
    >
      <Text
        class={`text-(--text-size-11) ${props.textClass ?? "text-popover-foreground"}`}
      >
        {props.label}
      </Text>
    </BaseTooltip>
  );
}
