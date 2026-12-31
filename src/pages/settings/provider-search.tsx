import { View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../../components/icon";
import { IconButton } from "../../components/icon-button";
import { tr } from "./ai-controls";

export function BrowserSearch(props: {
  id: string;
  placeholder: string;
  value: string;
  change: (text: string) => void;
}) {
  return (
    <View class="flex-1 min-w-0 h-8 flex-row items-center gap-2 px-2 rounded-md border border-border-strong focus-within:border-steel">
      <Icon name="search" size={14} />
      <Input
        testID={props.id}
        accessibilityLabel={props.placeholder}
        placeholder={props.placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        class="flex-1 min-w-0 h-8 text-(--text-size-12) text-foreground"
        value={props.value}
        onChange={({ value }) => props.change(value)}
      />
      <If when={!!props.value}>
        <IconButton
          icon="close"
          label={tr("clear")}
          size={20}
          onPress={() => props.change("")}
        />
      </If>
    </View>
  );
}
